[Setup]
AppId=org.hcb.contest-center
AppName=HCB CC
AppPublisher=HCB
AppVersion={#Version}
DefaultDirName={localappdata}\Programs\HCB CC
DefaultGroupName=HCB CC
UninstallDisplayIcon={app}\{#Runner}
PrivilegesRequired=lowest
ArchitecturesAllowed={#HostArchitecture}
ArchitecturesInstallIn64BitMode={#HostArchitecture}
DisableDirPage=no
UsePreviousAppDir=yes
AlwaysShowDirOnReadyPage=yes
DisableProgramGroupPage=yes
SetupIconFile=..\desktop\packaging\hcb.ico
WizardStyle=modern
OutputDir={#OutDir}
OutputBaseFilename={#Stem}-Setup
Compression=lzma2
SolidCompression=yes
[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[InstallDelete]
Type: files; Name: "{app}\bin\submit.exe"; Check: IsLegacyCCCommand(ExpandConstant('{app}\bin\submit.exe'))
Type: files; Name: "{app}\bin\hcb-print.exe"; Check: IsLegacyCCCommand(ExpandConstant('{app}\bin\hcb-print.exe'))
[Icons]
Name: "{group}\HCB CC"; Filename: "{app}\{#Runner}"
Name: "{userdesktop}\HCB CC"; Filename: "{app}\{#Runner}"; Tasks: desktopicon
[Run]
Filename: "{app}\{#Runner}"; Description: "{cm:LaunchProgram,HCB CC}"; Flags: nowait postinstall skipifsilent

[Code]
function GetFileAttributes(Path: String): Cardinal;
  external 'GetFileAttributesW@kernel32.dll stdcall';

function IsPlainPath(const Path: String): Boolean;
var
  Attributes: Cardinal;
begin
  Attributes := GetFileAttributes(Path);
  Result := (Attributes <> $FFFFFFFF) and ((Attributes and $0400) = 0);
end;

function IsLegacyCCCommand(const Path: String): Boolean;
var
  AppDir, InstalledDir: String;
  Contents: AnsiString;
  Size: Int64;
begin
  Result := False;
  AppDir := ExpandConstant('{app}');
  if not RegQueryStringValue(HKCU,
    'Software\Microsoft\Windows\CurrentVersion\Uninstall\org.hcb.contest-center_is1',
    'InstallLocation', InstalledDir) then Exit;
  if CompareText(AddBackslash(InstalledDir), AddBackslash(AppDir)) <> 0 then Exit;
  if not IsPlainPath(AppDir) or not IsPlainPath(ExtractFileDir(Path)) or not IsPlainPath(Path) then Exit;
  if not FileSize64(Path, Size) or (Size > 16 * 1024 * 1024) then Exit;
  if not LoadStringFromFile(Path, Contents) then Exit;
  // Both strings identify the CC binaries from RC1 through RC4, independently of the filename.
  Result := (Copy(Contents, 1, 2) = 'MZ') and
    (Pos(' | submit A.cpp [--problem A] [--lang ', String(Contents)) > 0) and
    (Pos('command.json', String(Contents)) > 0);
end;
