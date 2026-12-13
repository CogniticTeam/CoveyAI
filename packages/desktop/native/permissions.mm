// System permissions Covey can ask macOS for itself (main process only).
//
// Electron has no API to read or request notification authorization, and none to ask for screen
// recording. This small Node-API addon fills those two gaps:
//
//   notificationStatus()   → Promise<'granted'|'denied'|'not-determined'|'provisional'|'unknown'>
//   requestNotifications() → Promise<{status, error}>  (system prompt the first time; later calls only
//                            read). error is null, or the UNErrorDomain code: 1 = notifications are not
//                            allowed for this app, which is what an ad-hoc signed Electron.app gets
//                            under npm start (no prompt is shown).
//   screenCaptureAllowed() → boolean          (CGPreflightScreenCaptureAccess, never prompts)
//   requestScreenCapture() → boolean          (CGRequestScreenCaptureAccess: the system alert that
//                                              sends the user to System Settings; macOS shows it
//                                              once per app, the user must still switch it on)
//
// Notification calls need a bundled, signed app. In `npm start` the bundle is Electron.app, so
// the prompt and the System Settings entry say "Electron", not Covey.
#import <Foundation/Foundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <UserNotifications/UserNotifications.h>
#include <node_api.h>
#include <string>

struct Pending {
	std::string status;
	bool asObject = false;
	bool hasError = false;
	long errorCode = 0;
	napi_deferred deferred = nullptr;
	napi_threadsafe_function tsfn = nullptr;
};

static const char *statusName(UNAuthorizationStatus status) {
	switch (status) {
		case UNAuthorizationStatusAuthorized: return "granted";
		case UNAuthorizationStatusDenied: return "denied";
		case UNAuthorizationStatusNotDetermined: return "not-determined";
		case UNAuthorizationStatusProvisional: return "provisional";
		default: return "unknown";
	}
}

static void settle(napi_env env, napi_value, void *, void *data) {
	Pending *pending = static_cast<Pending *>(data);
	if (env) {
		napi_value value;
		napi_create_string_utf8(env, pending->status.c_str(), pending->status.size(), &value);
		if (pending->asObject) {
			napi_value object, error;
			napi_create_object(env, &object);
			napi_set_named_property(env, object, "status", value);
			if (pending->hasError) napi_create_int64(env, pending->errorCode, &error);
			else napi_get_null(env, &error);
			napi_set_named_property(env, object, "error", error);
			value = object;
		}
		napi_resolve_deferred(env, pending->deferred, value);
	}
	napi_release_threadsafe_function(pending->tsfn, napi_tsfn_release);
	delete pending;
}

static napi_value withPending(napi_env env, bool asObject, void (^work)(Pending *)) {
	Pending *pending = new Pending();
	pending->asObject = asObject;
	napi_value promise, name;
	if (napi_create_promise(env, &pending->deferred, &promise) != napi_ok
		|| napi_create_string_utf8(env, "covey-permissions", NAPI_AUTO_LENGTH, &name) != napi_ok
		|| napi_create_threadsafe_function(env, nullptr, nullptr, name, 0, 1, nullptr, nullptr, nullptr, settle, &pending->tsfn) != napi_ok) {
		delete pending;
		napi_throw_error(env, nullptr, "covey-permissions: could not start");
		return nullptr;
	}
	// UNUserNotificationCenter aborts the process outside an app bundle (for example plain node),
	// and @try does not reliably catch it, so check first and report "unknown".
	NSBundle *bundle = [NSBundle mainBundle];
	if (![bundle.bundleURL.pathExtension isEqualToString:@"app"] || !bundle.bundleIdentifier.length) {
		pending->status = "unknown";
		napi_call_threadsafe_function(pending->tsfn, pending, napi_tsfn_blocking);
		return promise;
	}
	work(pending);
	return promise;
}

static void readStatus(Pending *pending) {
	[[UNUserNotificationCenter currentNotificationCenter] getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
		pending->status = statusName(settings.authorizationStatus);
		napi_call_threadsafe_function(pending->tsfn, pending, napi_tsfn_blocking);
	}];
}

static napi_value NotificationStatus(napi_env env, napi_callback_info) {
	return withPending(env, false, ^(Pending *pending) { readStatus(pending); });
}

static napi_value RequestNotifications(napi_env env, napi_callback_info) {
	return withPending(env, true, ^(Pending *pending) {
		UNAuthorizationOptions options = UNAuthorizationOptionAlert | UNAuthorizationOptionSound | UNAuthorizationOptionBadge;
		[[UNUserNotificationCenter currentNotificationCenter] requestAuthorizationWithOptions:options completionHandler:^(BOOL, NSError *error) {
			if (error) { pending->hasError = true; pending->errorCode = (long)error.code; }
			readStatus(pending);
		}];
	});
}

static napi_value boolean(napi_env env, bool value) {
	napi_value result;
	napi_get_boolean(env, value, &result);
	return result;
}

static napi_value ScreenCaptureAllowed(napi_env env, napi_callback_info) { return boolean(env, CGPreflightScreenCaptureAccess()); }
static napi_value RequestScreenCapture(napi_env env, napi_callback_info) { return boolean(env, CGRequestScreenCaptureAccess()); }

static void define(napi_env env, napi_value exports, const char *name, napi_callback cb) {
	napi_value fn;
	napi_create_function(env, name, NAPI_AUTO_LENGTH, cb, nullptr, &fn);
	napi_set_named_property(env, exports, name, fn);
}

NAPI_MODULE_INIT() {
	define(env, exports, "notificationStatus", NotificationStatus);
	define(env, exports, "requestNotifications", RequestNotifications);
	define(env, exports, "screenCaptureAllowed", ScreenCaptureAllowed);
	define(env, exports, "requestScreenCapture", RequestScreenCapture);
	return exports;
}
