#!/usr/bin/env python3
"""Run the real SwiftUI views with isolated HTTP/credential fixtures, never a production login bypass.

An iPad shows two columns; use the iPhone Duo simulator for the side strip and the folded postures.
"""
import argparse
import json
import os
import pathlib
import plistlib
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET

parser = argparse.ArgumentParser()
parser.add_argument("--destination", default="platform=iOS Simulator,name=iPad mini (A17 Pro)")
parser.add_argument("--only-testing", action="append", default=[], help="Run only a test identifier such as InteractionTests/SidebarUITests/testComposerOuterWhitespaceDismissesKeyboard")
parser.add_argument("--build-only", action="store_true", help="Only build the fixture host and tests (build-for-testing), for launching the host by hand")
parser.add_argument("--configuration", default="Debug", choices=["Debug", "Release"], help="Release with --build-only makes a host for `--bench`, see InteractionTests/PerformanceBench.swift")
parser.add_argument("--keep-recordings", action="store_true", help="Keep native UI screen recordings, including successful tests")
args = parser.parse_args()
source = pathlib.Path(__file__).resolve().parent
subprocess.run(["bash", str(source / "prepare-qq-sdk.sh")], check=True)
workspace = pathlib.Path(tempfile.mkdtemp(prefix="tora-interaction-"))
shutil.copytree(source / ".qq-sdk", workspace / ".qq-sdk")
shutil.copytree(source / "Covey", workspace / "Covey")
shutil.copytree(source / "Covey.xcodeproj", workspace / "Covey.xcodeproj")
shutil.copytree(source / "Configuration", workspace / "Configuration")
for folder in ["Shared", "CoveyShare", "CoveyWidgets", "scripts"]:
    shutil.copytree(source / folder, workspace / folder)
shutil.copyfile(source / "InteractionTests/FixtureApp.swift", workspace / "Covey/CoveyApp.swift")
shutil.copyfile(source / "InteractionTests/PerformanceBench.swift", workspace / "Covey/PerformanceBench.swift")
test_dir = workspace / "InteractionTests"
test_dir.mkdir()
for tests in sorted((source / "InteractionTests").glob("*UITests.swift")):
    shutil.copyfile(tests, test_dir / tests.name)

project = workspace / "Covey.xcodeproj/project.pbxproj"
data = json.loads(subprocess.check_output(["plutil", "-convert", "json", "-o", "-", str(project)]))
objects = data["objects"]
app = "A10000000000000000000006"
root = objects[data["rootObject"]]
host_entitlements = workspace / "InteractionHost.entitlements"
host_identity = "TORAUI0000.com.cogniticteam.tora.interactionhost"
host_entitlements.write_bytes(plistlib.dumps({
    "application-identifier": host_identity,
    "keychain-access-groups": [host_identity],
    "com.apple.developer.team-identifier": "TORAUI0000",
    "com.apple.security.application-groups": ["group.com.cogniticteam.tora"],
    "get-task-allow": True,
}))
for obj in objects.values():
    settings = obj.get("buildSettings", {})
    if "PRODUCT_BUNDLE_IDENTIFIER" in settings:
        # Extensions keep their suffix so they stay nested under the host's bundle identifier.
        suffix = settings["PRODUCT_BUNDLE_IDENTIFIER"].removeprefix("com.cogniticteam.tora")
        settings["PRODUCT_BUNDLE_IDENTIFIER"] = "com.cogniticteam.tora.interactionhost" + suffix
        # An isolated ad-hoc simulator identity is needed to exercise the real Keychain.
        # No developer certificate, provisioning update, or production access group is used.
        settings["CODE_SIGNING_ALLOWED"] = "YES"
        settings["CODE_SIGN_IDENTITY"] = "-"
        settings["CODE_SIGN_STYLE"] = "Manual"
        settings["DEVELOPMENT_TEAM"] = ""
        if suffix:
            # The share extension keeps only its App Group entitlement.
            if "CODE_SIGN_ENTITLEMENTS" in settings:
                settings["CODE_SIGN_ENTITLEMENTS"] = str(workspace / "Configuration/CoveyShare.entitlements")
        else:
            settings["CODE_SIGN_ENTITLEMENTS"] = str(host_entitlements)
            settings["INFOPLIST_KEY_CFBundleDisplayName"] = os.environ.get("COVEY_TEST_NAME", "Covey UI Test")  # the name shows on an iPad's status bar

# The image page's sample pictures are Desktop's folder, which lies outside this copy.
for obj in objects.values():
    if obj.get("isa") == "PBXFileReference" and obj.get("name") == "image-ideas":
        obj["path"] = str((source / obj["path"]).resolve())
        obj["sourceTree"] = "<absolute>"

def add(number, value):
    key = f"B{number:023X}"
    objects[key] = value
    return key

product = add(1, {"isa": "PBXFileReference", "explicitFileType": "wrapper.cfbundle", "path": "InteractionTests.xctest", "sourceTree": "BUILT_PRODUCTS_DIR"})
group = add(2, {"isa": "PBXFileSystemSynchronizedRootGroup", "path": "InteractionTests", "sourceTree": "<group>"})
sources = add(3, {"isa": "PBXSourcesBuildPhase", "buildActionMask": 2147483647, "files": [], "runOnlyForDeploymentPostprocessing": 0})
frameworks = add(4, {"isa": "PBXFrameworksBuildPhase", "buildActionMask": 2147483647, "files": [], "runOnlyForDeploymentPostprocessing": 0})
settings = {"GENERATE_INFOPLIST_FILE": "YES", "PRODUCT_BUNDLE_IDENTIFIER": "com.cogniticteam.tora.interactiontests", "PRODUCT_NAME": "$(TARGET_NAME)", "SDKROOT": "iphoneos", "IPHONEOS_DEPLOYMENT_TARGET": "26.0", "TARGETED_DEVICE_FAMILY": "1,2", "SWIFT_VERSION": "5.0", "TEST_TARGET_NAME": "Covey", "CODE_SIGNING_ALLOWED": "YES", "CODE_SIGN_IDENTITY": "-", "CODE_SIGN_STYLE": "Manual", "DEVELOPMENT_TEAM": ""}
configs = [add(i, {"isa": "XCBuildConfiguration", "name": name, "buildSettings": settings.copy()}) for i, name in [(5, "Debug"), (6, "Release")]]
config_list = add(7, {"isa": "XCConfigurationList", "buildConfigurations": configs, "defaultConfigurationIsVisible": 0, "defaultConfigurationName": "Debug"})
proxy = add(8, {"isa": "PBXContainerItemProxy", "containerPortal": data["rootObject"], "proxyType": 1, "remoteGlobalIDString": app, "remoteInfo": "Covey"})
dependency = add(9, {"isa": "PBXTargetDependency", "target": app, "targetProxy": proxy})
target = add(10, {"isa": "PBXNativeTarget", "buildConfigurationList": config_list, "buildPhases": [sources, frameworks], "buildRules": [], "dependencies": [dependency], "fileSystemSynchronizedGroups": [group], "name": "InteractionTests", "productName": "InteractionTests", "productReference": product, "productType": "com.apple.product-type.bundle.ui-testing"})
root["targets"].append(target)
root["attributes"]["TargetAttributes"][target] = {"CreatedOnToolsVersion": "27.2", "TestTargetID": app}
objects[root["mainGroup"]]["children"].append(group)
objects[root["productRefGroup"]]["children"].append(product)
project.write_bytes(plistlib.dumps(data))
scheme = workspace / "Covey.xcodeproj/xcshareddata/xcschemes/Covey.xcscheme"
xml = ET.parse(scheme)
if args.keep_recordings:
    xml.find("TestAction").set("systemAttachmentLifetime", "keepAlways")
    xml.find("TestAction").set("preferredScreenCaptureFormat", "screenRecording")
testables = ET.SubElement(xml.find("TestAction"), "Testables")
test = ET.SubElement(testables, "TestableReference", {"skipped": "NO"})
ET.SubElement(test, "BuildableReference", {"BuildableIdentifier": "primary", "BlueprintIdentifier": target, "BuildableName": "InteractionTests.xctest", "BlueprintName": "InteractionTests", "ReferencedContainer": "container:Covey.xcodeproj"})
# Local StoreKit prices for the test host only, so the plans page renders priced cards without App Store sandbox.
plans = json.loads((source / "Covey/Resources/CoveySubscriptionPlans.json").read_text())
storekit_subscriptions = []
for plan in plans:
    for key, period, price in (("monthlyProductID", "P1M", plan.get("monthlyUSD")), ("yearlyProductID", "P1Y", plan.get("yearlyUSD"))):
        if plan.get(key):
            storekit_subscriptions.append({
                "adHocOffers": [], "codeOffers": [], "displayPrice": f"{price:.2f}", "familyShareable": False,
                "groupNumber": len(storekit_subscriptions) + 1, "internalID": f"{9000000 + len(storekit_subscriptions)}",
                "introductoryOffer": None, "localizations": [{"description": plan["name"], "displayName": plan["name"], "locale": "en_US"}],
                "productID": plan[key], "recurringSubscriptionPeriod": period, "referenceName": plan[key],
                "subscriptionGroupID": "90000000", "type": "RecurringSubscription"})
storekit_text = json.dumps({
    "identifier": "INTERACTION-STOREKIT", "nonRenewingSubscriptions": [], "products": [],
    "settings": {"_storefront": "USA", "_locale": "en_US"},
    "subscriptionGroups": [{"id": "90000000", "localizations": [], "name": "Covey", "subscriptions": storekit_subscriptions}],
    "version": {"major": 4, "minor": 0}}, indent=2)
(workspace / "InteractionSubscriptions.storekit").write_text(storekit_text)
(test_dir / "InteractionSubscriptions.storekit").write_text(storekit_text)
for action in ("LaunchAction", "TestAction"):
    node = xml.find(action)
    if node is not None:
        ET.SubElement(node, "StoreKitConfigurationFileReference", {"identifier": str(workspace / "InteractionSubscriptions.storekit")})
xml.write(scheme, encoding="UTF-8", xml_declaration=True)
print(f"Isolated native UI test workspace: {workspace}", flush=True)
subprocess.run(["xcodebuild", "build-for-testing" if args.build_only else "test", "-project", str(workspace / "Covey.xcodeproj"), "-scheme", "Covey", "-configuration", args.configuration, "-destination", args.destination, "-derivedDataPath", str(workspace / "build"), ] + ([] if args.build_only else ["-resultBundlePath", str(workspace / "results.xcresult")]) + ["-parallel-testing-enabled", "NO", "CODE_SIGNING_ALLOWED=YES", "CODE_SIGN_IDENTITY=-"] + ["-only-testing:" + name for name in args.only_testing], check=True)
if args.build_only:
    print(f"Fixture host: {workspace / 'build/Build/Products' / (args.configuration + '-iphonesimulator') / 'Covey.app'}", flush=True)
