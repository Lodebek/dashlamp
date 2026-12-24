/**
 * Presses a button in the PC's real "Is this device yours?" window, through Windows' accessibility
 * interface, the way a person or a screen reader would. The window is found by the code it shows,
 * so this can never answer a question about some other device.
 *
 * This puts a real window on the screen of whoever is at this computer, so it runs only when
 * DASHLAMP_E2E_REAL_WINDOW=1 says so (nobody else is using the screen).
 */
import { spawnSync } from 'node:child_process';

export const REAL_WINDOW = process.env.DASHLAMP_E2E_REAL_WINDOW === '1';

const SCRIPT = `
param([string]$Code, [string]$Button, [int]$Seconds)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$A = [Windows.Automation.AutomationElement]
$root = $A::RootElement
$want = ($Code -replace '[^0-9a-fA-F]', '').ToLower()
$deadline = (Get-Date).AddSeconds($Seconds)
while ((Get-Date) -lt $deadline) {
  $wins = $root.FindAll([Windows.Automation.TreeScope]::Children, (New-Object Windows.Automation.PropertyCondition($A::NameProperty, 'DashLamp: is this device yours?')))
  foreach ($w in $wins) {
    if (-not $w.Current.Name.StartsWith('DashLamp')) { continue }
    $texts = $w.FindAll([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::Text)))
    $shown = ''
    foreach ($t in $texts) { if ((($t.Current.Name) -replace '[^0-9a-fA-F]', '').ToLower() -eq $want) { $shown = $t.Current.Name } }
    if ($shown) {
      Start-Sleep -Milliseconds 500
      # Another program may have the keyboard (a game, say). Its controls are never read.
      $f = $A::FocusedElement
      $focused = if ($f.Current.ProcessId -eq $w.Current.ProcessId) { $f.Current.Name } else { '(another program has the keyboard)' }
      $btn = $w.FindFirst([Windows.Automation.TreeScope]::Descendants, (New-Object Windows.Automation.PropertyCondition($A::NameProperty, $Button)))
      if (-not $btn) { "error=button not found"; exit 1 }
      $btn.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
      "shown=$shown"; "focused=$focused"; "pressed=$Button"; exit 0
    }
  }
  Start-Sleep -Milliseconds 300
}
"error=no window showing that code"; exit 1
`;

export interface Pressed {
  /** The code as the window showed it. */
  shown: string;
  /** The control that had keyboard focus when the window was found. */
  focused: string;
}

export function pressInConfirmWindow(fingerprint: string, button: "Yes, the codes match" | "No, don't trust it", seconds = 40): Pressed {
  if (!REAL_WINDOW) throw new Error('This drives a real window on the screen. Set DASHLAMP_E2E_REAL_WINDOW=1 to allow it.');
  const encoded = Buffer.from(`& { ${SCRIPT} } -Code '${fingerprint.replace(/[^0-9a-fA-F -]/g, '')}' -Button "${button.replace(/"/g, '')}" -Seconds ${seconds}`, 'utf16le').toString('base64');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { encoding: 'utf8', windowsHide: true, timeout: (seconds + 20) * 1000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const get = (k: string) => out.match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1]?.trim() ?? '';
  if (r.status !== 0 || !get('pressed')) throw new Error(`The "Is this device yours?" window: ${get('error') || out.slice(0, 300)}`);
  return { shown: get('shown'), focused: get('focused') };
}
