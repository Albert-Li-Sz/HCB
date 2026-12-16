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
[Icons]
Name: "{group}\HCB CC"; Filename: "{app}\{#Runner}"
Name: "{userdesktop}\HCB CC"; Filename: "{app}\{#Runner}"; Tasks: desktopicon
[Run]
Filename: "{app}\{#Runner}"; Description: "{cm:LaunchProgram,HCB CC}"; Flags: nowait postinstall skipifsilent
