#!/usr/bin/env python3
"""Validate bundled translations, placeholders and localized Swift source keys."""
from pathlib import Path
import collections,json,re,subprocess,tempfile,platform
ROOT=Path(__file__).resolve().parents[2]
manifest=json.loads((ROOT/'ios/localization-manifest.json').read_text())['strings']
first=['en','en-GB','zh-Hans','zh-HK','zh-Hant']
added='ar es fr ru'.split()
codes=first+added
# Texts no code asks for any more are marked "retired" in the manifest. The added languages were never given them.
retired={key for key,row in manifest.items() if row.get('retired')}
# Extra wordings for counted numbers, see AppLanguage.pluralForm.
one={'en','en-GB','es','fr','ru'};few={'ar','ru'}
errors=[]
actual={path.stem for path in (ROOT/'ios/Covey/Resources').glob('*.lproj')}
if actual!=set(codes):errors.append('Unexpected language bundles: '+repr(sorted(actual ^ set(codes))))
def tokens(s):return sorted(re.findall(r'%(?:\d+\$)?@|%%',s))
for code in codes:
 folder=ROOT/'ios/Covey/Resources'/(code+'.lproj')
 try:
  raw=subprocess.check_output(['plutil','-convert','json','-o','-',str(folder/'Localizable.strings')]);entries=json.loads(raw)
 except Exception:errors.append(code+': invalid strings file');continue
 plurals={key:value for key,value in entries.items() if re.search('#(one|few)$',key)}
 needed=set(manifest)-(retired if code in added else set())
 if set(entries)-set(plurals)!=needed:errors.append(code+': missing or extra keys '+repr(sorted((set(entries)-set(plurals))^needed)[:5]))
 for key,value in plurals.items():
  base,form=key.rsplit('#',1)
  if base not in needed or tokens(value)!=tokens(base) or code not in (one if form=='one' else few):errors.append(code+': plural form '+key)
 if code in few:
  forms=collections.Counter(key.rsplit('#',1)[0] for key in plurals)
  if any(count!=len({code}&one)+1 for count in forms.values()) or not forms:errors.append(code+': incomplete plural forms')
 for key,row in manifest.items():
  if key not in needed:continue
  value=entries.get(key)
  if not isinstance(value,str) or not value.strip():errors.append(code+': empty '+key);continue
  if tokens(value)!=tokens(row['source']):errors.append(code+': invalid placeholders '+key)
  if tokens(row['source']) and re.search(r'%(?!\d+\$@|@|%)',value):errors.append(code+': invalid format token '+key)
 privacy=json.loads(subprocess.check_output(['plutil','-convert','json','-o','-',str(folder/'InfoPlist.strings')]))
 if set(privacy)!={'NSCameraUsageDescription','NSMicrophoneUsageDescription','NSPhotoLibraryAddUsageDescription'} or not all(privacy.values()):errors.append(code+': missing privacy copy')
# The widgets have a small table of their own; every language needs the same keys, and every key they show must be in it.
widgets={code:json.loads(subprocess.check_output(['plutil','-convert','json','-o','-',str(ROOT/'ios/CoveyWidgets'/(code+'.lproj')/'Localizable.strings')])) for code in codes}
shown=set(re.findall(r'"([^"\n]*[\u4e00-\u9fff][^"\n]*)"',''.join(path.read_text() for path in [*(ROOT/'ios/CoveyWidgets').glob('*.swift'),ROOT/'ios/Shared/QuickEntry.swift'])))
for code,table in widgets.items():
 if set(table)!=shown or not all(value.strip() for value in table.values()):errors.append(code+': widget texts '+repr(sorted(set(table)^shown)))
# The share extension, the phrases for Siri, and the two tables only the added languages have.
def table(path):return json.loads(subprocess.check_output(['plutil','-convert','json','-o','-',str(ROOT/'ios'/path)]))
def compare(path,keys,marks):
 entries=table(path)
 if set(entries)!=set(keys) or not all(value.strip() for value in entries.values()):errors.append(path+': missing, extra or empty keys')
 for key,source in keys.items():
  if sorted(re.findall(marks,entries.get(key,'')))!=sorted(re.findall(marks,source)):errors.append(path+': placeholders '+key)
share=table('CoveyShare/en.lproj/Localizable.strings');phrases=table('Covey/Resources/en.lproj/AppShortcuts.strings')
ideas={idea['id']+'.'+part:idea[part][2] for idea in json.loads((ROOT/'ios/Covey/Resources/ImageIdeas.json').read_text())['ideas'] for part in ('title','prompt')}
math=(ROOT/'ios/Covey/Services/MathSpeech.swift').read_text();math=math[math.index('static let english = Words('):math.index('static let simplified = Words(')]
formulas,signs=math.split('signs: [');words=dict(re.findall(r'(\w+): "([^"]*)"',formulas));words.update({'sign.'+a:b for a,b in re.findall(r'"([^"]+)": "([^"]*)"',signs)})
for code in codes:
 compare('CoveyShare/'+code+'.lproj/Localizable.strings',share,r'%d')
 compare('Covey/Resources/'+code+'.lproj/AppShortcuts.strings',phrases,r'\$\{applicationName\}')
 for extension in ('CoveyShare','CoveyWidgets'):
  if table(extension+'/'+code+'.lproj/InfoPlist.strings')!={'CFBundleDisplayName':'Covey'}:errors.append(code+': '+extension+' name')
for code in added:
 compare('Covey/Resources/'+code+'.lproj/ImageIdeas.strings',ideas,r'%')
 compare('Covey/Resources/'+code+'.lproj/MathSpeech.strings',words,r'%\d')
# Every language in the app is one the project file and AppLanguage know, and the other way round.
regions=set(re.findall(r'^\t+"?([\w-]+)"?,$',re.search(r'knownRegions = \((.*?)\);',(ROOT/'ios/Covey.xcodeproj/project.pbxproj').read_text(),re.S)[1],re.M))-{'Base'}
if regions!=set(codes):errors.append('Project languages '+repr(sorted(regions^set(codes))))
known=set(re.findall(r'\w+ = "([\w-]+)"',(ROOT/'ios/Covey/Services/AppLanguage.swift').read_text().split('var id:')[0]))
if known!=set(added)|{'en-GB','en-US','zh','zh-HK','zh-TW'}:errors.append('AppLanguage '+repr(sorted(known)))
# SwiftSyntax comes from the installed Xcode toolchain, no downloaded parser.
developer=Path(subprocess.check_output(['xcode-select','-p'],text=True).strip())
host=developer/'Toolchains/XcodeDefault.xctoolchain/usr/lib/swift/host'
sdk=subprocess.check_output(['xcrun','--sdk','macosx','--show-sdk-path'],text=True).strip()
with tempfile.TemporaryDirectory(prefix='tora-localization-audit-') as temporary:
 temporary=Path(temporary);binary=temporary/'inventory';inventory=temporary/'source.json'
 subprocess.run(['xcrun','swiftc','-sdk',sdk,'-target',platform.machine()+'-apple-macosx14.0','-I',str(host),'-L',str(host),'-Xlinker','-rpath','-Xlinker',str(host),str(ROOT/'ios/scripts/localization-inventory.swift'),'-o',str(binary)],check=True,capture_output=True)
 subprocess.run([str(binary),str(ROOT/'ios/Covey'),str(inventory)],check=True)
 def decode(s):
  return re.sub(r'\\(u\{[0-9a-fA-F]+\}|[nrt0"\x27\\])',lambda m:chr(int(m[1][2:-1],16)) if m[1].startswith('u{') else {'n':'\n','r':'\r','t':'\t','0':'\0','"':'"',"'":"'",'\\':'\\'}[m[1]],s)
 for row in json.loads(inventory.read_text()):
  source=Path(row['file']).read_bytes();prefix=source[:row['start']].rstrip()
  if prefix.endswith((b'L10n.text(', b'L10n.runtime(', b'menuAction(')):
   key=decode(row['key'])
   if row['arguments']:key=re.sub(r'%(?!\d+\$@)','%%',key)
   if key not in manifest:errors.append(Path(row['file']).name+': unregistered '+key)
   elif key in retired:errors.append(Path(row['file']).name+': marked as retired '+key)
 # The parser above sees one plain text per call. Texts chosen by a condition, and dates without a language, are found here.
 for path in (ROOT/'ios/Covey').rglob('*.swift'):
  source=path.read_text()
  for pair in re.findall(r'(?:L10n\.(?:text|runtime)|menuAction)\([^"\n]*\? "([^"\\\n]*)" : "([^"\\\n]*)"',source):
   for key in pair:
    if key not in manifest or key in retired:errors.append(path.name+': unregistered or retired '+key)
  if re.search(r'\.formatted\(date:',source):errors.append(path.name+': a date without L10n.locale')
 if errors:
  print('\n'.join(errors));raise SystemExit(1)
print(json.dumps({'languages':len(codes),'keys_per_language':len(manifest)-len(retired),'retired_keys':len(retired),'privacy_tables':len(codes),'swift_keys':'PASS','formats':'PASS'}))
