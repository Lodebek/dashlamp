/**
 * "Is this device yours?" on the PC's own screen.
 *
 * When a device is added to the account, the server hands its public key to this PC. The server
 * is not trusted to say whose key that is, so nothing is accepted from the device until the person
 * at the PC has compared the code on the device with the code this PC computed from the key it
 * received. `dashlamp trust <code>` does that in a terminal; this asks the same question in a
 * window, so pairing a phone does not need a terminal.
 *
 * The answer is "yes" only if the person pressed Yes. A closed box, a timeout, no desktop to show
 * it on, or any error is "unanswered", and the device stays untrusted. The default button is No.
 */
import { spawn } from 'node:child_process';

export interface PhoneToConfirm {
  /** As the server named it, already reduced to one clean line. */
  name: string;
  /** Computed on this PC from the key it received: 20 hex digits in groups of four. */
  fingerprint: string;
  /** The code of this PC's own keys, which the device will ask the person to compare. */
  pcCode?: string;
}

export type PhoneConfirmAnswer = 'yes' | 'no' | 'unanswered';
export type PhoneConfirm = (phone: PhoneToConfirm) => Promise<PhoneConfirmAnswer>;

export const CONFIRM_TITLE = 'DashLamp: is this device yours?';

export function confirmText(phone: PhoneToConfirm): string {
  return [
    `A device called "${phone.name}" was just added to your DashLamp account.`,
    'It is asking to send replies to the agents on this PC.',
    '',
    'The code this PC received for it:',
    '',
    `        ${phone.fingerprint.replace(/-/g, '  ')}`,
    '',
    'Look at the device. Press Yes only if it shows exactly this code.',
    'Press No if the code is different, or if you did not just pair a device.',
    ...(phone.pcCode ? ['', `This computer's code: ${phone.pcCode.replace(/-/g, '  ')}`, 'The device will ask you to compare this one too.'] : []),
  ].join('\n');
}

export const CODE_TITLE = "DashLamp: this computer's code";

export function codeText(deviceName: string): string {
  return `Compare this with the code on ${deviceName}. If they match, press Yes on that device.`;
}

/**
 * The window: drawn by this script with WPF (part of Windows; nothing to install), in the web
 * app's colours, light or dark with the system. Names and codes are set as text after the layout
 * is loaded, never pasted into the markup. Prints answer=6 for Yes, answer=7 for No and answer=-1
 * for a window that was closed or ran out of time. If WPF cannot start, it falls back to the
 * plain system message box, so the question is still asked.
 *
 * With DASHLAMP_CONFIRM_PREVIEW set to a file path it draws the window into that PNG and shows
 * nothing (used to check the design).
 */
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$codeOnly = $env:DASHLAMP_CONFIRM_MODE -eq 'code'
$name = $env:DASHLAMP_CONFIRM_NAME
$code = $env:DASHLAMP_CONFIRM_CODE
$pcCode = $env:DASHLAMP_CONFIRM_PC_CODE
$seconds = [int]$env:DASHLAMP_CONFIRM_SECONDS
$preview = $env:DASHLAMP_CONFIRM_PREVIEW
try {
  Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
  $light = $true
  try { $light = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize' -Name AppsUseLightTheme).AppsUseLightTheme -ne 0 } catch {}
  if ($env:DASHLAMP_CONFIRM_THEME -eq 'dark') { $light = $false }
  if ($env:DASHLAMP_CONFIRM_THEME -eq 'light') { $light = $true }
  if ($light) { $c = @{ surface='#FFFFFF'; surface2='#EFEFEA'; line='#E2E2DA'; ink='#16181B'; ink2='#52575F'; accent='#2E49C9'; accentHover='#263EAE'; accentInk='#FFFFFF'; hover='#E4E4DD' } }
  else        { $c = @{ surface='#16191D'; surface2='#1D2126'; line='#2B3038'; ink='#ECEEF0'; ink2='#A5ACB5'; accent='#8FA1FF'; accentHover='#A7B5FF'; accentInk='#0E1013'; hover='#262B32' } }
  $xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="DashLamp: is this device yours?" Width="496" SizeToContent="Height" WindowStyle="None" AllowsTransparency="True"
        Background="Transparent" ResizeMode="NoResize" Topmost="True" ShowInTaskbar="True" WindowStartupLocation="CenterScreen"
        FontFamily="Segoe UI Variable Text, Segoe UI" TextOptions.TextFormattingMode="Ideal" UseLayoutRounding="True">
  <Window.Resources>
    <Style x:Key="Btn" TargetType="Button">
      <Setter Property="FontSize" Value="15"/>
      <Setter Property="FontWeight" Value="SemiBold"/>
      <Setter Property="Height" Value="44"/>
      <Setter Property="Cursor" Value="Hand"/>
      <Setter Property="Foreground" Value="$($c.ink)"/>
      <Setter Property="Background" Value="$($c.surface2)"/>
      <Setter Property="BorderBrush" Value="$($c.line)"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Grid>
              <Border x:Name="b" CornerRadius="10" Background="{TemplateBinding Background}" BorderBrush="{TemplateBinding BorderBrush}" BorderThickness="1">
                <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
              <Border x:Name="f" CornerRadius="13" BorderBrush="$($c.accent)" BorderThickness="2" Margin="-3" Visibility="Collapsed"/>
            </Grid>
            <ControlTemplate.Triggers>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="f" Property="Visibility" Value="Visible"/></Trigger>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Background" Value="$($c.hover)"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
    <Style x:Key="Primary" TargetType="Button" BasedOn="{StaticResource Btn}">
      <Setter Property="Foreground" Value="$($c.accentInk)"/>
      <Setter Property="Background" Value="$($c.accent)"/>
      <Setter Property="BorderBrush" Value="$($c.accent)"/>
      <Setter Property="Template">
        <Setter.Value>
          <ControlTemplate TargetType="Button">
            <Grid>
              <Border x:Name="b" CornerRadius="10" Background="{TemplateBinding Background}">
                <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
              </Border>
              <Border x:Name="f" CornerRadius="13" BorderBrush="$($c.accent)" BorderThickness="2" Margin="-3" Visibility="Collapsed"/>
            </Grid>
            <ControlTemplate.Triggers>
              <Trigger Property="IsKeyboardFocused" Value="True"><Setter TargetName="f" Property="Visibility" Value="Visible"/></Trigger>
              <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="b" Property="Background" Value="$($c.accentHover)"/></Trigger>
            </ControlTemplate.Triggers>
          </ControlTemplate>
        </Setter.Value>
      </Setter>
    </Style>
  </Window.Resources>
  <Border x:Name="Card" Margin="28" CornerRadius="18" Background="$($c.surface)" BorderBrush="$($c.line)" BorderThickness="1">
    <Border.Effect><DropShadowEffect BlurRadius="36" ShadowDepth="8" Direction="270" Opacity="0.28" Color="#000000"/></Border.Effect>
    <StackPanel Margin="28,24,28,24">
      <StackPanel Orientation="Horizontal">
        <Ellipse Width="10" Height="10" Fill="$($c.accent)" VerticalAlignment="Center"/>
        <TextBlock Text="DashLamp" Margin="8,0,0,0" FontSize="13" FontWeight="SemiBold" Foreground="$($c.ink2)" VerticalAlignment="Center"/>
      </StackPanel>
      <TextBlock x:Name="Heading" Text="Is this device yours?" Margin="0,14,0,0" FontFamily="Segoe UI Variable Display, Segoe UI" FontSize="24" FontWeight="SemiBold" Foreground="$($c.ink)"/>
      <TextBlock x:Name="Lead" Margin="0,8,0,0" FontSize="14.5" LineHeight="21" TextWrapping="Wrap" Foreground="$($c.ink2)"/>
      <Border Margin="0,18,0,0" Padding="18,14,18,16" CornerRadius="12" Background="$($c.surface2)">
        <StackPanel>
          <TextBlock x:Name="Label" Text="The code this PC received" FontSize="12.5" Foreground="$($c.ink2)"/>
          <Viewbox Margin="0,8,0,0" Stretch="Uniform" StretchDirection="DownOnly" HorizontalAlignment="Center">
            <TextBlock x:Name="Code" FontFamily="Cascadia Mono, Consolas" FontSize="23" FontWeight="SemiBold" Foreground="$($c.ink)"/>
          </Viewbox>
          <TextBlock x:Name="PcLine" Margin="0,10,0,0" FontSize="12.5" TextWrapping="Wrap" Foreground="$($c.ink2)" Visibility="Collapsed"/>
        </StackPanel>
      </Border>
      <TextBlock x:Name="Ask" Margin="0,16,0,0" FontSize="14.5" LineHeight="21" TextWrapping="Wrap" Foreground="$($c.ink)"
                 Text="Look at the device. Press Yes only if it shows exactly this code. If the code is different, or you did not just pair a device, press No."/>
      <Grid Margin="0,20,0,0">
        <Grid.ColumnDefinitions><ColumnDefinition Width="*"/><ColumnDefinition Width="12"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
        <Button x:Name="No" Grid.Column="0" Style="{StaticResource Btn}" Content="No, don't trust it" IsDefault="True"/>
        <Button x:Name="Yes" Grid.Column="2" Style="{StaticResource Primary}" Content="Yes, the codes match"/>
      </Grid>
      <TextBlock x:Name="Foot" Margin="0,14,0,0" FontSize="12.5" TextWrapping="Wrap" Foreground="$($c.ink2)"/>
    </StackPanel>
  </Border>
</Window>
"@
  $window = [Windows.Markup.XamlReader]::Parse($xaml)
  $window.FindName('Lead').Text = [char]0x201C + $name + [char]0x201D + ' was just added to your DashLamp account. It is asking to send replies to the agents on this PC.'
  $window.FindName('Code').Text = ($code -replace '-', '  ')
  if ($pcCode) {
    $window.FindName('PcLine').Text = "This computer's code: " + ($pcCode -replace '-', '  ') + '. The device will ask you to compare this one too.'
    $window.FindName('PcLine').Visibility = 'Visible'
  }
  $mins = [Math]::Max(1, [int][Math]::Round($seconds / 60))
  $window.FindName('Foot').Text = "Nothing is trusted unless you press Yes. This window closes by itself after $mins minute$(if ($mins -ne 1) {'s'})."
  if ($codeOnly) {
    # The same window, showing this computer's code large, with one button.
    $window.Title = $env:DASHLAMP_CONFIRM_TITLE
    $window.FindName('Heading').Text = "This computer's code"
    $window.FindName('Lead').Text = $env:DASHLAMP_CONFIRM_TEXT
    $window.FindName('Label').Visibility = 'Collapsed'
    $window.FindName('Code').Text = ($code -replace '-', '  ')
    $window.FindName('Code').FontSize = 34
    $window.FindName('Ask').Visibility = 'Collapsed'
    $window.FindName('PcLine').Visibility = 'Collapsed'
    $window.FindName('Yes').Visibility = 'Collapsed'
    [Windows.Controls.Grid]::SetColumnSpan($window.FindName('No'), 3)
    $window.FindName('No').Content = 'Close'
    $window.FindName('Foot').Text = "This window closes by itself after $mins minutes."
  }
  if ($preview) {
    $root = $window.Content
    $window.Content = $null
    $host2 = New-Object Windows.Controls.Border
    $host2.Background = [Windows.Media.Brushes]::Transparent
    $host2.Width = 496
    $host2.Child = $root
    $host2.Measure((New-Object Windows.Size(496, [double]::PositiveInfinity)))
    $host2.Arrange((New-Object Windows.Rect(0, 0, 496, $host2.DesiredSize.Height)))
    $host2.UpdateLayout()
    $bmp = New-Object Windows.Media.Imaging.RenderTargetBitmap(992, [int]($host2.ActualHeight * 2), 192, 192, [Windows.Media.PixelFormats]::Pbgra32)
    $bmp.Render($host2)
    $enc = New-Object Windows.Media.Imaging.PngBitmapEncoder
    $enc.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bmp))
    $fs = [IO.File]::Create($preview); $enc.Save($fs); $fs.Close()
    [Console]::Out.Write('answer=-1')
    exit 0
  }
  $script:answer = -1
  $window.FindName('Yes').Add_Click({ $script:answer = 6; $window.Close() })
  $window.FindName('No').Add_Click({ $script:answer = 7; $window.Close() })
  $window.Add_MouseLeftButtonDown({ try { $window.DragMove() } catch {} })
  $window.Add_KeyDown({ param($s, $e) if ($e.Key -eq 'Escape') { $window.Close() } })
  $window.Add_Loaded({ $window.Activate() | Out-Null; $window.FindName('No').Focus() | Out-Null })
  $timer = New-Object Windows.Threading.DispatcherTimer
  $timer.Interval = [TimeSpan]::FromSeconds($seconds)
  $timer.Add_Tick({ $timer.Stop(); $window.Close() })
  $timer.Start()
  $window.ShowDialog() | Out-Null
  $timer.Stop()
  [Console]::Out.Write("answer=$($script:answer)")
} catch {
  if ($preview -or $env:DASHLAMP_CONFIRM_NO_FALLBACK) { [Console]::Out.Write("failed=$($_.Exception.Message)"); exit 1 }
  $shell = New-Object -ComObject WScript.Shell
  if ($codeOnly) {
    $r = $shell.Popup($env:DASHLAMP_CONFIRM_TEXT + [Environment]::NewLine + [Environment]::NewLine + ($code -replace '-', '  '), $seconds, $env:DASHLAMP_CONFIRM_TITLE, 0 + 64 + 4096 + 65536)
  } else {
    $r = $shell.Popup($env:DASHLAMP_CONFIRM_TEXT, $seconds, $env:DASHLAMP_CONFIRM_TITLE, 4 + 32 + 256 + 4096 + 65536)
  }
  [Console]::Out.Write("answer=$r")
}
`;

/** A Yes/No window on the Windows desktop. The texts travel in environment variables, never in the command. */
export function windowsPhoneConfirm(timeoutSeconds = 600, title = CONFIRM_TITLE, extraEnv: Record<string, string> = {}): PhoneConfirm {
  return (phone) =>
    new Promise<PhoneConfirmAnswer>((resolve) => {
      let out = '';
      let settled = false;
      const done = (a: PhoneConfirmAnswer): void => {
        if (settled) return;
        settled = true;
        resolve(a);
      };
      try {
        const child = spawn(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
          {
            windowsHide: true,
            stdio: ['ignore', 'pipe', 'ignore'],
            env: {
              ...process.env,
              DASHLAMP_CONFIRM_TEXT: confirmText(phone),
              DASHLAMP_CONFIRM_TITLE: title,
              DASHLAMP_CONFIRM_SECONDS: String(timeoutSeconds),
              DASHLAMP_CONFIRM_NAME: phone.name,
              DASHLAMP_CONFIRM_CODE: phone.fingerprint,
              DASHLAMP_CONFIRM_PC_CODE: phone.pcCode ?? '',
              ...extraEnv,
            },
          },
        );
        child.stdout.on('data', (d) => (out += String(d)));
        child.on('error', () => done('unanswered'));
        child.on('exit', () => done(/answer=6\b/.test(out) ? 'yes' : /answer=7\b/.test(out) ? 'no' : 'unanswered'));
        // The box closes itself; this only covers a helper that hangs.
        setTimeout(() => {
          try {
            child.kill();
          } catch {
            /* gone */
          }
          done('unanswered');
        }, (timeoutSeconds + 20) * 1000).unref();
      } catch {
        done('unanswered');
      }
    });
}

/** The box where this PC can show one; elsewhere null, and `dashlamp trust` is the way. */
export function defaultPhoneConfirm(): PhoneConfirm | null {
  // DASHLAMP_CONFIRM_WINDOW=off removes the on-screen question (for machines with nobody at the
  // screen, and for automated tests). It can only take the question away: nothing is trusted
  // without it except by `dashlamp trust <fingerprint>`.
  if (process.env.DASHLAMP_CONFIRM_WINDOW === 'off') return null;
  return process.platform === 'win32' ? windowsPhoneConfirm() : null;
}

/** What the code window is told, all in environment variables, never in the command. */
export function codeWindowEnv(deviceName: string, pcCode: string): Record<string, string> {
  return {
    DASHLAMP_CONFIRM_MODE: 'code',
    DASHLAMP_CONFIRM_TITLE: CODE_TITLE,
    DASHLAMP_CONFIRM_TEXT: codeText(deviceName),
    DASHLAMP_CONFIRM_CODE: pcCode,
    DASHLAMP_CONFIRM_SECONDS: '600',
  };
}

/** Puts this computer's code on its own screen. True when the window was started. */
export type CodeWindow = (deviceName: string, pcCode: string) => Promise<boolean>;

export function windowsCodeWindow(): CodeWindow {
  return (deviceName, pcCode) =>
    new Promise<boolean>((resolve) => {
      try {
        const child = spawn(
          'powershell.exe',
          ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')],
          { windowsHide: true, stdio: 'ignore', env: { ...process.env, ...codeWindowEnv(deviceName, pcCode) } },
        );
        child.on('error', () => resolve(false));
        child.on('spawn', () => resolve(true));
        setTimeout(() => child.kill(), 620_000).unref();
        child.unref();
      } catch {
        resolve(false);
      }
    });
}

/** The window where this PC can show one; elsewhere null, and `dashlamp fingerprint` is the way. */
export function defaultCodeWindow(): CodeWindow | null {
  if (process.env.DASHLAMP_CONFIRM_WINDOW === 'off') return null;
  return process.platform === 'win32' ? windowsCodeWindow() : null;
}
