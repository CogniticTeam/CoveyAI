// Covey Computer Use: the small helper app that carries out Covey's computer-use actions.
//
// Why a separate app: macOS grants Screen Recording and Accessibility to an app identity.
// With this helper the grants belong to "Covey Computer Use", not to Covey itself, so the
// main app never needs them and the user sees exactly which program can see and control
// the screen. Covey starts it through Launch Services (`open -a`), which makes it its own
// "responsible process" for privacy checks.
//
// Protocol: newline-delimited JSON over a Unix socket that only this user can open.
//   · The first message on a connection must be {"op":"hello","token":"..."} with the token
//     Covey wrote to --token-file (mode 0600). The file is read again for every connection.
//   · The peer must run as the same user, and when this helper is signed by a team, the peer
//     must be signed by the same team.
//   · Each request {"id":n,"op":"...",...} gets one reply {"id":n,"ok":true,"result":...} or
//     {"id":n,"ok":false,"code":"...","error":"..."}.
// It quits by itself after ten idle minutes.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <CoreGraphics/CoreGraphics.h>
#import <ImageIO/ImageIO.h>
#import <Security/Security.h>
#import <sys/socket.h>
#import <sys/stat.h>
#import <sys/un.h>
#import <unistd.h>

static NSString *const kVersion = @"1.1.0";
static NSString *gSocketPath;
static NSString *gTokenFile;
static NSString *gOwnTeam;
static volatile int gClients = 0;
static volatile CFAbsoluteTime gLastActivity = 0;
static const CFTimeInterval kIdleQuit = 600;

// ------------------------------------------------------------------ errors

@interface HelperError : NSObject
+ (NSDictionary *)code:(NSString *)code message:(NSString *)message;
@end
@implementation HelperError
+ (NSDictionary *)code:(NSString *)code message:(NSString *)message {
  return @{ @"__error": @YES, @"code": code, @"error": message };
}
@end

static BOOL IsError(id value) {
  return [value isKindOfClass:[NSDictionary class]] && [((NSDictionary *)value)[@"__error"] boolValue];
}

static double Num(NSDictionary *req, NSString *key, double fallback) {
  id v = req[key];
  return [v isKindOfClass:[NSNumber class]] ? [v doubleValue] : fallback;
}

// ------------------------------------------------------------------ permissions

static BOOL HasAccessibility(void) { return AXIsProcessTrusted(); }
static BOOL HasScreen(void) { return CGPreflightScreenCaptureAccess(); }

static NSDictionary *NeedAccessibility(void) {
  return [HelperError code:@"accessibility-permission"
                   message:@"Covey Computer Use does not have Accessibility permission."];
}

// ------------------------------------------------------------------ signing

static NSString *TeamOfSelf(void) {
  SecCodeRef code = NULL;
  if (SecCodeCopySelf(kSecCSDefaultFlags, &code) != errSecSuccess || !code) return @"";
  CFDictionaryRef info = NULL;
  NSString *team = @"";
  if (SecCodeCopySigningInformation((SecStaticCodeRef)code, kSecCSSigningInformation, &info) == errSecSuccess && info) {
    id t = ((__bridge NSDictionary *)info)[(__bridge NSString *)kSecCodeInfoTeamIdentifier];
    if ([t isKindOfClass:[NSString class]]) team = t;
    CFRelease(info);
  }
  CFRelease(code);
  return team;
}

static BOOL PeerAllowed(int fd) {
  uid_t uid = 0; gid_t gid = 0;
  if (getpeereid(fd, &uid, &gid) != 0 || uid != getuid()) return NO;
  if (gOwnTeam.length == 0) return YES;  // development build (ad-hoc signed): same user is enough
  pid_t pid = 0;
  socklen_t len = sizeof(pid);
  if (getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &len) != 0 || pid <= 0) return NO;
  SecCodeRef code = NULL;
  NSDictionary *attrs = @{ (__bridge NSString *)kSecGuestAttributePid: @(pid) };
  if (SecCodeCopyGuestWithAttributes(NULL, (__bridge CFDictionaryRef)attrs, kSecCSDefaultFlags, &code) != errSecSuccess || !code) return NO;
  NSString *text = [NSString stringWithFormat:@"anchor apple generic and certificate leaf[subject.OU] = \"%@\"", gOwnTeam];
  SecRequirementRef req = NULL;
  BOOL ok = NO;
  if (SecRequirementCreateWithString((__bridge CFStringRef)text, kSecCSDefaultFlags, &req) == errSecSuccess && req) {
    ok = SecCodeCheckValidity(code, kSecCSDefaultFlags, req) == errSecSuccess;
    CFRelease(req);
  }
  CFRelease(code);
  return ok;
}

static BOOL TokenMatches(NSString *given) {
  NSString *expected = [[NSString stringWithContentsOfFile:gTokenFile encoding:NSUTF8StringEncoding error:nil]
      stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  if (expected.length < 32 || ![given isKindOfClass:[NSString class]]) return NO;
  NSData *a = [expected dataUsingEncoding:NSUTF8StringEncoding];
  NSData *b = [given dataUsingEncoding:NSUTF8StringEncoding];
  if (a.length != b.length) return NO;
  const uint8_t *pa = a.bytes, *pb = b.bytes;
  uint8_t diff = 0;
  for (NSUInteger i = 0; i < a.length; i++) diff |= pa[i] ^ pb[i];
  return diff == 0;
}

// ------------------------------------------------------------------ reading the screen

static NSArray *Screens(void) {
  NSMutableArray *out = [NSMutableArray array];
  CGFloat mainHeight = NSScreen.screens.firstObject.frame.size.height;
  for (NSScreen *s in NSScreen.screens) {
    NSRect f = s.frame, v = s.visibleFrame;
    // AppKit's origin is bottom-left of the main screen; Covey uses top-left global coordinates.
    [out addObject:@{
      @"x": @(f.origin.x), @"y": @(mainHeight - f.origin.y - f.size.height),
      @"w": @(f.size.width), @"h": @(f.size.height),
      @"vx": @(v.origin.x), @"vy": @(mainHeight - v.origin.y - v.size.height),
      @"vw": @(v.size.width), @"vh": @(v.size.height),
      @"scale": @(s.backingScaleFactor),
    }];
  }
  return out;
}

static NSDictionary *WindowTable(void) {
  NSMutableArray *wins = [NSMutableArray array];
  CFArrayRef raw = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID);
  NSMutableDictionary *bundles = [NSMutableDictionary dictionary];
  for (NSDictionary *w in (__bridge NSArray *)raw) {
    NSDictionary *b = w[(__bridge NSString *)kCGWindowBounds];
    NSNumber *alpha = w[(__bridge NSString *)kCGWindowAlpha];
    if (!b || (alpha && alpha.doubleValue <= 0)) continue;
    NSNumber *pid = w[(__bridge NSString *)kCGWindowOwnerPID];
    NSString *bundle = bundles[pid];
    if (!bundle) {
      bundle = [NSRunningApplication runningApplicationWithProcessIdentifier:pid.intValue].bundleIdentifier ?: @"";
      bundles[pid] = bundle;
    }
    [wins addObject:@{
      @"id": w[(__bridge NSString *)kCGWindowNumber] ?: @0,
      @"pid": pid ?: @0,
      @"app": w[(__bridge NSString *)kCGWindowOwnerName] ?: @"",
      @"bundle": bundle,
      @"layer": w[(__bridge NSString *)kCGWindowLayer] ?: @0,
      @"x": b[@"X"] ?: @0, @"y": b[@"Y"] ?: @0, @"w": b[@"Width"] ?: @0, @"h": b[@"Height"] ?: @0,
    }];
  }
  if (raw) CFRelease(raw);
  NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
  id frontInfo = front ? @{ @"app": front.localizedName ?: @"", @"bundle": front.bundleIdentifier ?: @"", @"pid": @(front.processIdentifier) } : [NSNull null];
  return @{ @"front": frontInfo, @"windows": wins };
}

static NSString *SelectionOf(AXUIElementRef element) {
  CFTypeRef value = NULL;
  NSString *text = nil;
  if (AXUIElementCopyAttributeValue(element, kAXSelectedTextAttribute, &value) == kAXErrorSuccess && value) {
    if (CFGetTypeID(value) == CFStringGetTypeID()) text = [(__bridge NSString *)value copy];
    CFRelease(value);
  }
  if (text.length) return text;
  // Web pages (WebKit, Chromium) describe what is selected as a range between two text markers.
  CFTypeRef range = NULL;
  if (AXUIElementCopyAttributeValue(element, CFSTR("AXSelectedTextMarkerRange"), &range) != kAXErrorSuccess || !range) return nil;
  value = NULL;
  if (AXUIElementCopyParameterizedAttributeValue(element, CFSTR("AXStringForTextMarkerRange"), range, &value) == kAXErrorSuccess && value) {
    if (CFGetTypeID(value) == CFStringGetTypeID()) text = [(__bridge NSString *)value copy];
    CFRelease(value);
  }
  CFRelease(range);
  return text;
}

/**
 * The text selected in the app in front, as that app reports it, or "" when it reports none. Only reads: it presses no
 * keys and leaves the pasteboard alone, so an app that does not describe its text gives nothing. Never reads password fields.
 */
static id Selection(void) {
  if (!HasAccessibility()) return NeedAccessibility();
  NSRunningApplication *front = NSWorkspace.sharedWorkspace.frontmostApplication;
  if (!front) return @{ @"text": @"", @"app": @"" };
  const NSUInteger limit = 20000;
  const CFAbsoluteTime deadline = CFAbsoluteTimeGetCurrent() + 2.5;
  AXUIElementRef app = AXUIElementCreateApplication(front.processIdentifier);
  AXUIElementSetMessagingTimeout(app, 1.0);
  // Browsers start describing their pages once something asks for the role of the app.
  CFTypeRef role = NULL;
  if (AXUIElementCopyAttributeValue(app, kAXRoleAttribute, &role) == kAXErrorSuccess && role) CFRelease(role);
  NSString *text = nil;
  CFTypeRef element = NULL;
  if (AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute, &element) != kAXErrorSuccess) element = NULL;
  // The selection of a page belongs to the page, not to the paragraph or button inside it that has the focus.
  for (int depth = 0; element && depth < 16 && CFAbsoluteTimeGetCurrent() < deadline; depth++) {
    AXUIElementRef current = (AXUIElementRef)element;
    AXUIElementSetMessagingTimeout(current, 1.0);
    CFTypeRef subrole = NULL;
    BOOL secure = AXUIElementCopyAttributeValue(current, kAXSubroleAttribute, &subrole) == kAXErrorSuccess && subrole
        && CFEqual(subrole, kAXSecureTextFieldSubrole);
    if (subrole) CFRelease(subrole);
    if (secure) break;
    text = SelectionOf(current);
    if ([text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length) break;
    text = nil;
    CFTypeRef parent = NULL;
    if (AXUIElementCopyAttributeValue(current, kAXParentAttribute, &parent) != kAXErrorSuccess) parent = NULL;
    CFRelease(element);
    element = parent;
  }
  if (element) CFRelease(element);
  CFRelease(app);
  if (text.length > limit) text = [text substringToIndex:[text rangeOfComposedCharacterSequenceAtIndex:limit].location];
  return @{ @"text": text ?: @"", @"app": front.localizedName ?: @"" };
}

static NSArray *Apps(void) {
  NSMutableArray *out = [NSMutableArray array];
  for (NSRunningApplication *a in NSWorkspace.sharedWorkspace.runningApplications) {
    if (a.activationPolicy != NSApplicationActivationPolicyRegular) continue;
    [out addObject:@{ @"app": a.localizedName ?: @"", @"bundle": a.bundleIdentifier ?: @"", @"active": @(a.active), @"hidden": @(a.hidden) }];
  }
  return out;
}

static NSDictionary *Position(void) {
  CGEventRef e = CGEventCreate(NULL);
  CGPoint p = CGEventGetLocation(e);
  CFRelease(e);
  return @{ @"x": @(p.x), @"y": @(p.y) };
}

/** Runs /usr/sbin/screencapture (a child of this helper, so it uses this helper's permission), then scales and encodes JPEG. */
static id Screenshot(NSDictionary *req) {
  NSString *dir = [NSTemporaryDirectory() stringByAppendingPathComponent:[NSUUID UUID].UUIDString];
  [[NSFileManager defaultManager] createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:@{ NSFilePosixPermissions: @0700 } error:nil];
  NSString *png = [dir stringByAppendingPathComponent:@"shot.png"];
  NSMutableArray *args = [NSMutableArray arrayWithObject:@"-x"];
  NSDictionary *rect = [req[@"rect"] isKindOfClass:[NSDictionary class]] ? req[@"rect"] : nil;
  if (rect) {
    [args addObjectsFromArray:@[ @"-R", [NSString stringWithFormat:@"%.0f,%.0f,%.0f,%.0f", Num(rect, @"x", 0), Num(rect, @"y", 0), Num(rect, @"w", 1), Num(rect, @"h", 1)] ]];
  } else {
    [args addObjectsFromArray:@[ @"-C", @"-D", [NSString stringWithFormat:@"%d", (int)Num(req, @"display", 0) + 1] ]];
  }
  [args addObject:png];
  NSTask *task = [NSTask new];
  task.executableURL = [NSURL fileURLWithPath:@"/usr/sbin/screencapture"];
  task.arguments = args;
  NSPipe *err = [NSPipe pipe];
  task.standardError = err;
  NSError *launchError = nil;
  if (![task launchAndReturnError:&launchError]) {
    return [HelperError code:@"capture-failed" message:launchError.localizedDescription ?: @"screencapture did not start"];
  }
  [task waitUntilExit];
  NSString *stderrText = [[NSString alloc] initWithData:[err.fileHandleForReading readDataToEndOfFile] encoding:NSUTF8StringEncoding] ?: @"";
  id result = nil;
  CGImageSourceRef src = CGImageSourceCreateWithURL((__bridge CFURLRef)[NSURL fileURLWithPath:png], NULL);
  CGImageRef image = src ? CGImageSourceCreateImageAtIndex(src, 0, NULL) : NULL;
  if (!image) {
    BOOL denied = !HasScreen() || [stderrText rangeOfString:@"could not create image"].location != NSNotFound;
    result = [HelperError code:denied ? @"screen-permission" : @"capture-failed"
                       message:denied ? @"Covey Computer Use does not have Screen Recording permission." : (stderrText.length ? stderrText : @"screencapture produced no image")];
  } else {
    size_t w = (size_t)MAX(1, Num(req, @"width", CGImageGetWidth(image)));
    size_t h = (size_t)MAX(1, Num(req, @"height", CGImageGetHeight(image)));
    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef ctx = CGBitmapContextCreate(NULL, w, h, 8, 0, cs, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
    CGContextSetInterpolationQuality(ctx, kCGInterpolationHigh);
    CGContextDrawImage(ctx, CGRectMake(0, 0, w, h), image);
    CGImageRef scaled = CGBitmapContextCreateImage(ctx);
    NSMutableData *jpeg = [NSMutableData data];
    CGImageDestinationRef dst = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)jpeg, CFSTR("public.jpeg"), 1, NULL);
    NSDictionary *opts = @{ (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @(MIN(1.0, MAX(0.1, Num(req, @"quality", 70) / 100.0))) };
    CGImageDestinationAddImage(dst, scaled, (__bridge CFDictionaryRef)opts);
    CGImageDestinationFinalize(dst);
    result = @{ @"data": [jpeg base64EncodedStringWithOptions:0], @"width": @(w), @"height": @(h) };
    CFRelease(dst);
    CGImageRelease(scaled);
    CGContextRelease(ctx);
    CGColorSpaceRelease(cs);
    CGImageRelease(image);
  }
  if (src) CFRelease(src);
  [[NSFileManager defaultManager] removeItemAtPath:dir error:nil];
  return result;
}

// ------------------------------------------------------------------ input

typedef struct { CGEventType down, up, drag; CGMouseButton button; } MouseKind;
static MouseKind MouseFor(NSString *name) {
  if ([name isEqualToString:@"right"]) return (MouseKind){ kCGEventRightMouseDown, kCGEventRightMouseUp, kCGEventRightMouseDragged, kCGMouseButtonRight };
  if ([name isEqualToString:@"middle"]) return (MouseKind){ kCGEventOtherMouseDown, kCGEventOtherMouseUp, kCGEventOtherMouseDragged, kCGMouseButtonCenter };
  return (MouseKind){ kCGEventLeftMouseDown, kCGEventLeftMouseUp, kCGEventLeftMouseDragged, kCGMouseButtonLeft };
}

static void PostMouse(CGEventType type, CGPoint p, CGMouseButton button, int64_t clickState, CGEventFlags flags) {
  CGEventRef e = CGEventCreateMouseEvent(NULL, type, p, button);
  if (clickState > 1) CGEventSetIntegerValueField(e, kCGMouseEventClickState, clickState);
  if (flags) CGEventSetFlags(e, flags);
  CGEventPost(kCGHIDEventTap, e);
  CFRelease(e);
}

static id Click(NSDictionary *req) {
  if (!HasAccessibility()) return NeedAccessibility();
  CGPoint p = CGPointMake(Num(req, @"x", 0), Num(req, @"y", 0));
  MouseKind m = MouseFor(req[@"button"]);
  int count = (int)MIN(3, MAX(1, Num(req, @"count", 1)));
  CGEventFlags flags = (CGEventFlags)Num(req, @"flags", 0);
  double hold = MIN(5000, MAX(0, Num(req, @"holdMs", 0))) / 1000.0;
  PostMouse(kCGEventMouseMoved, p, kCGMouseButtonLeft, 0, 0);
  for (int c = 1; c <= count; c++) {
    PostMouse(m.down, p, m.button, c, flags);
    if (hold > 0) [NSThread sleepForTimeInterval:hold];
    PostMouse(m.up, p, m.button, c, flags);
  }
  return Position();
}

static id Move(NSDictionary *req) {
  if (!HasAccessibility()) return NeedAccessibility();
  PostMouse(kCGEventMouseMoved, CGPointMake(Num(req, @"x", 0), Num(req, @"y", 0)), kCGMouseButtonLeft, 0, 0);
  return Position();
}

static id Drag(NSDictionary *req) {
  if (!HasAccessibility()) return NeedAccessibility();
  CGPoint from = CGPointMake(Num(req, @"fromX", 0), Num(req, @"fromY", 0));
  CGPoint to = CGPointMake(Num(req, @"toX", 0), Num(req, @"toY", 0));
  MouseKind m = MouseFor(req[@"button"]);
  PostMouse(kCGEventMouseMoved, from, kCGMouseButtonLeft, 0, 0);
  [NSThread sleepForTimeInterval:0.06];
  PostMouse(m.down, from, m.button, 1, 0);
  [NSThread sleepForTimeInterval:0.06];
  const int steps = 24;
  for (int i = 1; i <= steps; i++) {
    CGPoint p = CGPointMake(from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps);
    PostMouse(m.drag, p, m.button, 1, 0);
    [NSThread sleepForTimeInterval:0.012];
  }
  [NSThread sleepForTimeInterval:0.06];
  PostMouse(m.up, to, m.button, 1, 0);
  return @{};
}

static id Scroll(NSDictionary *req) {
  if (!HasAccessibility()) return NeedAccessibility();
  NSDictionary *at = [req[@"at"] isKindOfClass:[NSDictionary class]] ? req[@"at"] : nil;
  if (at) {
    PostMouse(kCGEventMouseMoved, CGPointMake(Num(at, @"x", 0), Num(at, @"y", 0)), kCGMouseButtonLeft, 0, 0);
    [NSThread sleepForTimeInterval:0.05];
  }
  CGEventRef e = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitLine, 2, (int32_t)Num(req, @"dy", 0), (int32_t)Num(req, @"dx", 0));
  CGEventPost(kCGHIDEventTap, e);
  CFRelease(e);
  return @{};
}

static void TypeText(NSString *text) {
  // At most 20 UTF-16 units per event (the API's limit), never splitting an emoji or a combined character.
  const NSUInteger chunk = 20;
  NSUInteger i = 0;
  while (i < text.length) {
    NSRange r = [text rangeOfComposedCharacterSequencesForRange:NSMakeRange(i, MIN(chunk, text.length - i))];
    UniChar buf[64];
    NSUInteger n = MIN(r.location + r.length - i, (NSUInteger)64);
    [text getCharacters:buf range:NSMakeRange(i, n)];
    for (int down = 1; down >= 0; down--) {
      CGEventRef e = CGEventCreateKeyboardEvent(NULL, 0, down);
      CGEventKeyboardSetUnicodeString(e, n, buf);
      CGEventPost(kCGHIDEventTap, e);
      CFRelease(e);
    }
    i += n;
    [NSThread sleepForTimeInterval:0.006];
  }
}

static id Type(NSDictionary *req) {
  if (!HasAccessibility()) return NeedAccessibility();
  NSString *text = [req[@"text"] isKindOfClass:[NSString class]] ? req[@"text"] : @"";
  TypeText(text);
  return @{ @"length": @(text.length) };
}

static void PostKey(CGKeyCode code, CGEventFlags flags) {
  for (int down = 1; down >= 0; down--) {
    CGEventRef e = CGEventCreateKeyboardEvent(NULL, code, down);
    CGEventSetFlags(e, flags);
    CGEventPost(kCGHIDEventTap, e);
    CFRelease(e);
  }
}

static id Key(NSDictionary *req) {
  if (!HasAccessibility()) return NeedAccessibility();
  if ([req[@"text"] isKindOfClass:[NSString class]]) { TypeText(req[@"text"]); return @{}; }
  PostKey((CGKeyCode)Num(req, @"code", 0), (CGEventFlags)Num(req, @"flags", 0));
  return @{};
}

/** Puts the text on the pasteboard, presses ⌘V, then puts back everything the user had there. */
static id Paste(NSDictionary *req) {
  if (!HasAccessibility()) return NeedAccessibility();
  NSString *text = [req[@"text"] isKindOfClass:[NSString class]] ? req[@"text"] : @"";
  NSPasteboard *pb = NSPasteboard.generalPasteboard;
  NSMutableArray *saved = [NSMutableArray array];
  for (NSPasteboardItem *item in pb.pasteboardItems ?: @[]) {
    NSPasteboardItem *copy = [NSPasteboardItem new];
    for (NSPasteboardType type in item.types) {
      NSData *data = [item dataForType:type];
      if (data) [copy setData:data forType:type];
    }
    [saved addObject:copy];
  }
  [pb clearContents];
  [pb setString:text forType:NSPasteboardTypeString];
  PostKey(9, kCGEventFlagMaskCommand);  // V
  [NSThread sleepForTimeInterval:0.35];
  [pb clearContents];
  if (saved.count) [pb writeObjects:saved];
  return @{ @"length": @(text.length), @"restored": @(saved.count) };
}

// ------------------------------------------------------------------ dispatch

static id HandleRequest(NSDictionary *req) {
  NSString *op = req[@"op"];
  if ([op isEqualToString:@"status"]) {
    return @{ @"version": kVersion, @"pid": @(getpid()), @"accessibility": @(HasAccessibility()), @"screen": @(HasScreen()),
              @"bundle": NSBundle.mainBundle.bundleIdentifier ?: @"", @"path": NSBundle.mainBundle.bundlePath ?: @"" };
  }
  if ([op isEqualToString:@"request"]) {
    NSString *kind = req[@"kind"];
    if ([kind isEqualToString:@"accessibility"]) {
      NSDictionary *opts = @{ (__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES };
      return @{ @"granted": @(AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)opts)) };
    }
    if ([kind isEqualToString:@"screen"]) return @{ @"granted": @(HasScreen() || CGRequestScreenCaptureAccess()) };
    return [HelperError code:@"bad-request" message:@"unknown permission kind"];
  }
  if ([op isEqualToString:@"screens"]) return Screens();
  if ([op isEqualToString:@"windows"]) return WindowTable();
  if ([op isEqualToString:@"apps"]) return Apps();
  if ([op isEqualToString:@"selection"]) return Selection();
  if ([op isEqualToString:@"position"]) return Position();
  if ([op isEqualToString:@"screenshot"]) return Screenshot(req);
  if ([op isEqualToString:@"click"]) return Click(req);
  if ([op isEqualToString:@"move"]) return Move(req);
  if ([op isEqualToString:@"drag"]) return Drag(req);
  if ([op isEqualToString:@"scroll"]) return Scroll(req);
  if ([op isEqualToString:@"type"]) return Type(req);
  if ([op isEqualToString:@"key"]) return Key(req);
  if ([op isEqualToString:@"paste"]) return Paste(req);
  if ([op isEqualToString:@"quit"]) {
    unlink(gSocketPath.fileSystemRepresentation);
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.1 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{ [NSApp terminate:nil]; });
    return @{};
  }
  return [HelperError code:@"bad-request" message:[NSString stringWithFormat:@"unknown op %@", op]];
}

static BOOL WriteLine(int fd, NSDictionary *obj) {
  NSMutableData *data = [[NSJSONSerialization dataWithJSONObject:obj options:0 error:nil] mutableCopy];
  if (!data) return NO;
  [data appendBytes:"\n" length:1];
  const uint8_t *p = data.bytes;
  size_t left = data.length;
  while (left > 0) {
    ssize_t n = write(fd, p, left);
    if (n <= 0) return NO;
    p += n; left -= (size_t)n;
  }
  return YES;
}

static void ServeClient(int fd) {
  __sync_fetch_and_add(&gClients, 1);
  BOOL authed = NO;
  BOOL peerOK = PeerAllowed(fd);
  NSMutableData *buffer = [NSMutableData data];
  uint8_t chunk[65536];
  while (peerOK) {
    ssize_t n = read(fd, chunk, sizeof(chunk));
    if (n <= 0) break;
    [buffer appendBytes:chunk length:(NSUInteger)n];
    if (buffer.length > 64 * 1024 * 1024) break;
    while (true) {
      const uint8_t *bytes = buffer.bytes;
      const uint8_t *nl = memchr(bytes, '\n', buffer.length);
      if (!nl) break;
      NSUInteger len = (NSUInteger)(nl - bytes);
      NSData *line = [buffer subdataWithRange:NSMakeRange(0, len)];
      [buffer replaceBytesInRange:NSMakeRange(0, len + 1) withBytes:NULL length:0];
      gLastActivity = CFAbsoluteTimeGetCurrent();
      NSDictionary *req = [NSJSONSerialization JSONObjectWithData:line options:0 error:nil];
      if (![req isKindOfClass:[NSDictionary class]]) continue;
      id reqId = req[@"id"] ?: [NSNull null];
      if (!authed) {
        if ([req[@"op"] isEqualToString:@"hello"] && TokenMatches(req[@"token"])) {
          authed = YES;
          __block id status = nil;
          dispatch_sync(dispatch_get_main_queue(), ^{ status = HandleRequest(@{ @"op": @"status" }); });
          WriteLine(fd, @{ @"id": reqId, @"ok": @YES, @"result": status });
          continue;
        }
        WriteLine(fd, @{ @"id": reqId, @"ok": @NO, @"code": @"unauthorized", @"error": @"bad token" });
        goto done;
      }
      __block id result = nil;
      dispatch_sync(dispatch_get_main_queue(), ^{
        @try { result = HandleRequest(req); }
        @catch (NSException *e) { result = [HelperError code:@"failed" message:e.reason ?: e.name]; }
      });
      if (IsError(result)) {
        WriteLine(fd, @{ @"id": reqId, @"ok": @NO, @"code": result[@"code"], @"error": result[@"error"] });
      } else {
        WriteLine(fd, @{ @"id": reqId, @"ok": @YES, @"result": result ?: @{} });
      }
    }
  }
done:
  close(fd);
  gLastActivity = CFAbsoluteTimeGetCurrent();
  __sync_fetch_and_sub(&gClients, 1);
}

static int Listen(void) {
  if (gSocketPath.fileSystemRepresentation == NULL || strlen(gSocketPath.fileSystemRepresentation) >= sizeof(((struct sockaddr_un *)0)->sun_path)) return -1;
  NSString *dir = gSocketPath.stringByDeletingLastPathComponent;
  [[NSFileManager defaultManager] createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:@{ NSFilePosixPermissions: @0700 } error:nil];
  struct sockaddr_un addr = { 0 };
  addr.sun_family = AF_UNIX;
  strlcpy(addr.sun_path, gSocketPath.fileSystemRepresentation, sizeof(addr.sun_path));
  // Another helper already serving this socket: leave it alone and quit.
  int probe = socket(AF_UNIX, SOCK_STREAM, 0);
  if (probe >= 0 && connect(probe, (struct sockaddr *)&addr, sizeof(addr)) == 0) { close(probe); return -2; }
  if (probe >= 0) close(probe);
  unlink(addr.sun_path);
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0) return -1;
  mode_t old = umask(0077);
  int bound = bind(fd, (struct sockaddr *)&addr, sizeof(addr));
  umask(old);
  if (bound != 0 || listen(fd, 8) != 0) { close(fd); return -1; }
  chmod(addr.sun_path, 0600);
  return fd;
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    NSArray<NSString *> *args = NSProcessInfo.processInfo.arguments;
    // --check-status FILE: write this app's current permission state and exit. Covey starts a fresh
    // copy for this while its permission guide is open, because a running process keeps seeing the
    // Screen Recording state it started with until it is relaunched.
    for (NSUInteger i = 1; i + 1 < args.count; i++) {
      if (![args[i] isEqualToString:@"--check-status"]) continue;
      NSDictionary *st = @{ @"accessibility": @(HasAccessibility()), @"screen": @(HasScreen()), @"version": kVersion };
      NSData *data = [NSJSONSerialization dataWithJSONObject:st options:0 error:nil];
      NSString *tmp = [args[i + 1] stringByAppendingString:@".tmp"];
      [data writeToFile:tmp atomically:NO];
      chmod(tmp.fileSystemRepresentation, 0600);
      rename(tmp.fileSystemRepresentation, args[i + 1].fileSystemRepresentation);
      return 0;
    }
    for (NSUInteger i = 1; i + 1 < args.count; i++) {
      if ([args[i] isEqualToString:@"--socket"]) gSocketPath = args[i + 1];
      if ([args[i] isEqualToString:@"--token-file"]) gTokenFile = args[i + 1];
    }
    if (!gSocketPath || !gTokenFile) {
      fprintf(stderr, "Covey Computer Use is started by Covey; it does nothing on its own.\n");
      return 64;
    }
    gOwnTeam = TeamOfSelf();
    int listenFd = Listen();
    if (listenFd == -2) return 0;
    if (listenFd < 0) { fprintf(stderr, "cannot listen on %s\n", gSocketPath.fileSystemRepresentation); return 70; }
    gLastActivity = CFAbsoluteTimeGetCurrent();

    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];

    [NSThread detachNewThreadWithBlock:^{
      while (true) {
        int client = accept(listenFd, NULL, NULL);
        if (client < 0) continue;
        [NSThread detachNewThreadWithBlock:^{ ServeClient(client); }];
      }
    }];
    [NSTimer scheduledTimerWithTimeInterval:30 repeats:YES block:^(NSTimer *timer) {
      if (gClients == 0 && CFAbsoluteTimeGetCurrent() - gLastActivity > kIdleQuit) {
        unlink(gSocketPath.fileSystemRepresentation);
        [NSApp terminate:nil];
      }
    }];
    [NSApp run];
  }
  return 0;
}
