; The Windows installer. Built by .github/workflows/release.yml from the
; Windows download folder that release/build.js assembles:
;
;   iscc /DAppVersion=45.0.0 /DSourceDir=dist\Queueify-windows-x64 /DOutputDir=dist release\queueify.iss
;
; It installs per user, with no admin prompt, into a folder the user owns -
; which is what lets the one-click updater replace app\ later without asking
; for permission. data\ is never in the installer, so installing over an
; older copy and uninstalling both leave the streamer's files alone.

#ifndef AppVersion
  #error Pass /DAppVersion=x.y.z
#endif
#ifndef SourceDir
  #error Pass /DSourceDir=path\to\Queueify-windows-x64
#endif
#ifndef OutputDir
  #define OutputDir "."
#endif

[Setup]
; Never change this: it is how Windows knows a new installer is the same app.
AppId={{6C1F2E8A-9B4D-4F1E-A6B2-51D0C3E7A9F4}
AppName=Queueify
AppVersion={#AppVersion}
AppVerName=Queueify {#AppVersion}
AppPublisher=Queueify
AppPublisherURL=https://queueify-docs.vercel.app
AppSupportURL=https://github.com/conditionull/queueify/issues
DefaultDirName={localappdata}\Programs\Queueify
DisableDirPage=auto
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir={#OutputDir}
OutputBaseFilename=Queueify-Setup
SetupIconFile={#SourceDir}\app\release\queueify.ico
UninstallDisplayIcon={app}\app\release\queueify.ico
UninstallDisplayName=Queueify
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; A running Queueify holds runtime\node.exe open. Offer to close it rather
; than failing halfway through copying files.
CloseApplications=yes
RestartApplications=no

[Tasks]
Name: "desktopicon"; Description: "Put a Queueify shortcut on the desktop"

[InstallDelete]
; The old app folder goes before the new one is copied in, so a file a newer
; version deleted does not linger. Leftovers of an interrupted one-click
; update go too. data\ and backups\ are not listed and are never touched.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\app.new"
Type: filesandordirs; Name: "{app}\app.new.partial"
Type: filesandordirs; Name: "{app}\app.old"
Type: filesandordirs; Name: "{app}\app.failed"
Type: files; Name: "{app}\update-download.tar.gz"
Type: files; Name: "{app}\.update-pending.json"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: recursesubdirs createallsubdirs ignoreversion

[Icons]
Name: "{autoprograms}\Queueify"; Filename: "{app}\Queueify.bat"; WorkingDir: "{app}"; IconFilename: "{app}\app\release\queueify.ico"
Name: "{autodesktop}\Queueify"; Filename: "{app}\Queueify.bat"; WorkingDir: "{app}"; IconFilename: "{app}\app\release\queueify.ico"; Tasks: desktopicon

[Run]
Filename: "{app}\Queueify.bat"; WorkingDir: "{app}"; Description: "Start Queueify now"; Flags: postinstall nowait shellexec skipifsilent

[UninstallDelete]
; What a one-click update wrote, which the installer never knew about.
; data\ and backups\ stay: uninstalling is not a reason to lose logins,
; settings and themes, and reinstalling picks them straight back up.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\app.new"
Type: filesandordirs; Name: "{app}\app.new.partial"
Type: filesandordirs; Name: "{app}\app.old"
Type: filesandordirs; Name: "{app}\app.failed"
Type: files; Name: "{app}\update-download.tar.gz"
Type: files; Name: "{app}\update-result.json"
Type: files; Name: "{app}\.update-pending.json"
Type: files; Name: "{app}\.started"
Type: files; Name: "{app}\.launcher.lock"

[Code]
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if (CurUninstallStep = usPostUninstall) and DirExists(ExpandConstant('{app}\data')) and not UninstallSilent then
    MsgBox('Your logins, settings and themes were kept in:' + #13#10 + ExpandConstant('{app}\data') + #13#10#13#10 +
      'Reinstalling picks them straight back up. Delete that folder yourself if you want them gone too.',
      mbInformation, MB_OK);
end;
