#!/bin/sh
set -eu

# Google Sign-In ships an independent resource bundle. Keep only the
# languages the app itself is translated into. Xcode's script sandbox allows
# deleting only what google-signin-localizations.xcfilelist names, so a language
# taken off the list below has to be added there. Builds under /tmp do not show it.
bundle="$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/GoogleSignIn_GoogleSignIn.bundle"
[ -d "$bundle" ] || exit 0

for localization in "$bundle"/*.lproj; do
    [ -d "$localization" ] || continue
    case "${localization##*/}" in
        en.lproj|en-*.lproj|en_*.lproj|zh.lproj|zh-*.lproj|zh_*.lproj|Base.lproj) ;;
        ar.lproj|es.lproj|es[-_]*.lproj|fr.lproj|fr[-_]*.lproj|ru.lproj) ;;
        *) /bin/rm -rf -- "$localization" ;;
    esac
done
