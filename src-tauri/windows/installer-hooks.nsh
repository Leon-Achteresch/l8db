!include LogicLib.nsh
!include "Win\RestartManager.nsh"

!define /ifndef L8DB_AUTOMATION_TASK "l8db\Automatisierung"
!define L8DB_CLOSE_POLLS 20
!define L8DB_CLOSE_POLL_MS 500

Var L8dbTaskDisabled
Var L8dbExitCode
Var L8dbUnattended
Var L8dbFilter
Var L8dbSession
Var L8dbRunning
Var L8dbPoll

!macro L8dbCheckRunning
  StrCpy $L8dbRunning 0
  !insertmacro RestartManager_StartSession $L8dbSession
  ${If} $L8dbSession != ""
    !insertmacro RestartManager_RegisterFile $L8dbSession "$INSTDIR\${MAINBINARYNAME}.exe"
    ${If} $0 = 0
      System::Call 'RSTRTMGR::RmGetList(i $L8dbSession, *i .r1, *i .r2, p 0, *i .r3) i .r0'
      ${If} $0 = 234
        IntOp $3 $3 & ${RmRebootReasonPermissionDenied}
        ${If} $3 <> 0
        ${OrIf} $L8dbUnattended = 1
          StrCpy $L8dbRunning 1
        ${EndIf}
        ${If} $3 = 0
        ${AndIf} $L8dbUnattended = 1
          System::Call 'RSTRTMGR::RmShutdown(i $L8dbSession, i ${RmForceShutdown}, p 0) i .r0'
        ${EndIf}
      ${EndIf}
    ${EndIf}
    !insertmacro RestartManager_EndSession $L8dbSession
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  nsExec::Exec 'schtasks /Change /TN "${L8DB_AUTOMATION_TASK}" /DISABLE'
  Pop $L8dbTaskDisabled
  StrCpy $L8dbUnattended 0
  ${If} $PassiveMode = 1
    StrCpy $L8dbUnattended 1
  ${EndIf}
  ${If} ${Silent}
    StrCpy $L8dbUnattended 1
  ${EndIf}
  StrCpy $L8dbFilter "$$_.CommandLine -match '--(mcp|automation-tick|run-task|list-tasks|ai-mcp-relay)'"
  ${If} $L8dbUnattended = 1
    StrCpy $L8dbFilter "$L8dbFilter -or $$_.ExecutablePath -eq $$env:L8DB_INSTALLED_EXE"
  ${EndIf}
  System::Call 'kernel32::SetEnvironmentVariable(t "L8DB_INSTALLED_EXE", t "$INSTDIR\${MAINBINARYNAME}.exe")'
  ${Do}
    nsExec::Exec `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process | Where-Object { $$_.Name -eq '${MAINBINARYNAME}.exe' -and ($L8dbFilter) } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force -ErrorAction SilentlyContinue; Wait-Process -Id $$_.ProcessId -Timeout 5 -ErrorAction SilentlyContinue }"`
    Pop $L8dbExitCode
    StrCpy $L8dbPoll 0
    ${Do}
      !insertmacro L8dbCheckRunning
      ${If} $L8dbRunning = 0
        ${ExitDo}
      ${EndIf}
      IntOp $L8dbPoll $L8dbPoll + 1
      ${If} $L8dbPoll >= ${L8DB_CLOSE_POLLS}
        ${ExitDo}
      ${EndIf}
      Sleep ${L8DB_CLOSE_POLL_MS}
    ${Loop}
    ${If} $L8dbRunning = 0
      ${ExitDo}
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "l8db läuft noch und konnte nicht beendet werden, zum Beispiel weil l8db mit Administratorrechten oder als MCP-Server eines KI-Programms läuft.$\r$\n$\r$\nBeende l8db und Programme, die l8db verwenden, und klicke auf „Wiederholen“." /SD IDCANCEL IDRETRY l8db_close_retry
    ${If} $L8dbTaskDisabled == "0"
      nsExec::Exec 'schtasks /Change /TN "${L8DB_AUTOMATION_TASK}" /ENABLE'
      Pop $L8dbExitCode
    ${EndIf}
    Abort "l8db konnte nicht beendet werden. Update abgebrochen."
    l8db_close_retry:
  ${Loop}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  StrCmp $L8dbTaskDisabled "0" 0 l8db_task_enabled
  nsExec::Exec 'schtasks /Change /TN "${L8DB_AUTOMATION_TASK}" /ENABLE'
  Pop $L8dbExitCode
  l8db_task_enabled:
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\App Paths\l8db.exe" "" "$INSTDIR\l8db.exe"
  WriteRegStr SHCTX "Software\Microsoft\Windows\CurrentVersion\App Paths\l8db.exe" "Path" "$INSTDIR"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegKey SHCTX "Software\Microsoft\Windows\CurrentVersion\App Paths\l8db.exe"
!macroend
