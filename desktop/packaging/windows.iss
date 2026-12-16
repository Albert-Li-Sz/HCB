[Setup]
AppId=org.hcb.desktop
AppName=HCB Desktop
AppVersion={#Version}
AppPublisher=HCB
DefaultDirName={localappdata}\Programs\HCB Desktop
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir={#OutDir}
OutputBaseFilename=HCB-Desktop-{#Version}-windows-x86_64-Setup
UninstallFilesDir={localappdata}\HCB\Uninstall
SetupIconFile=hcb.ico
UninstallDisplayIcon={app}\{#Runner}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes
DisableWelcomePage=no
DisableDirPage=no
UsePreviousAppDir=yes
AlwaysShowDirOnReadyPage=yes
CloseApplications=no
RestartApplications=no

[Messages]
WelcomeLabel1=安装 [name]
WelcomeLabel2=向导将为当前用户安装工作台与打印服务。%n%n升级前请先暂停接单，处理未回报与待核对任务，再选择「停止后台并退出」。已保存的配对与打印记录会保留。
WizardSelectDir=选择安装位置
SelectDirDesc=将 [name] 安装到哪里？
SelectDirLabel3=[name] 将安装到以下文件夹。
SelectDirBrowseLabel=可直接输入路径或点击「浏览」选择当前用户有写入权限的文件夹。升级时建议保留原目录。
ButtonWizardBrowse=浏览(&R)…
BrowseDialogTitle=选择安装文件夹
BrowseDialogLabel=请选择文件夹，然后点击「确定」。
ButtonNewFolder=新建文件夹(&M)
ButtonOK=确定
DiskSpaceMBLabel=至少需要 [mb] MB 可用磁盘空间。
ReadyMemoDir=安装位置
ReadyLabel1=即将为当前用户安装 [name]。
FinishedLabel=安装完成。打开工作台即可配对或进入演练。
ButtonNext=下一步(&N) >
ButtonBack=< 上一步(&B)
ButtonInstall=安装(&I)
ButtonFinish=完成(&F)
ButtonCancel=取消

[Tasks]
Name: desktopicon; Description: "创建桌面快捷方式"; Flags: unchecked

[Files]
Source: "{#Stage}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\HCB Desktop"; Filename: "{app}\{#Runner}"
Name: "{autodesktop}\HCB Desktop"; Filename: "{app}\{#Runner}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#Runner}"; Description: "启动 HCB Desktop"; Flags: nowait postinstall skipifsilent

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Locator, Service, Running: Variant;
begin
  Result := '';
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('.', 'root\CIMV2');
    Running := Service.ExecQuery('SELECT Name FROM Win32_Process WHERE Name = ''{#Runner}'' OR Name = ''hcb-desktop.exe'' OR Name = ''hcb-worker.exe''');
    if Running.Count > 0 then
      Result := 'HCB 正在运行。请暂停接单、核对任务，在设置中点击「停止后台并退出」，然后重试。';
  except
    Result := '无法检查 HCB 运行状态，请检查系统 WMI 服务后重试。';
  end;
end;
