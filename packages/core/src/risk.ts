/**
 * The risky-command list: what a PC marks as high-risk, so that allowing it from a locked-enabled
 * device takes one more fingerprint or face. It is a list of known shapes, not a judgement: a
 * command written another way gets through it, and the person still reads what they allow.
 * The reasons are fixed short sentences, shown to the person.
 */

export const RISK_REASONS = {
  delete: 'Deletes files or folders',
  disk: 'Erases or overwrites a disk',
  force_push: 'Force-pushes or throws away git history',
  pipe: 'Downloads something and runs it',
  secrets: 'Reads or changes keys or credentials',
} as const;

export type Risk = (typeof RISK_REASONS)[keyof typeof RISK_REASONS];

/** A command word at the start of the line or after ; | & ( or a substitution, with sudo and the like before it. */
const at = String.raw`(?:^|[;&|\n(\x60]|\$\()\s*(?:(?:sudo|doas|nohup|time|command|xargs(?:\s+-\S+)*)\s+)*(?:[\w./\\:-]*[/\\])?`;
const cmd = (words: string, rest = ''): RegExp => new RegExp(`${at}(?:${words})(?:\\.exe)?(?![\\w-])${rest}`, 'i');

/** Names of files that hold keys or credentials, wherever they sit. */
const SECRET_FILE =
  /(?:^|[\s"'=/\\@<])(?:\.env(?:\.(?!example\b|sample\b|template\b)[\w-]+)?(?![\w.-])|id_(?:rsa|dsa|ecdsa|ed25519)(?![\w.-])|[\w.-]*\.(?:pem|pfx|p12|key|ppk|keystore|jks)(?![\w.-])|\.ssh[/\\](?!known_hosts|config\b|[\w.-]*\.pub)|\.aws[/\\]credentials|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.docker[/\\]config\.json|\.kube[/\\]config|credentials(?:\.json|\.db|\.xml|\.yml|\.yaml)?(?![\w.-])|secrets?\.(?:json|ya?ml|toml|env|txt)|(?:access[_-]?)?tokens?\.(?:txt|json))/i;

const COMMANDS: readonly (readonly [Risk, RegExp])[] = [
  // Destructive file commands.
  [RISK_REASONS.delete, cmd('rm', String.raw`[^;&|\n]*\s(?:-[a-z]*[rf][a-z]*|--recursive|--force)\b`)],
  [RISK_REASONS.delete, cmd('Remove-Item|ri|rm|del|erase|rmdir|rd', String.raw`[^;&|\n]*\s(?:-r(?:ec(?:urse)?)?|-fo(?:rce)?|/s|/q)(?![\w-])`)],
  [RISK_REASONS.delete, cmd('shred|wipefs|srm')],
  [RISK_REASONS.delete, /\bfind\b[^;&|\n]*\s-(?:delete\b|exec\s+rm\b)/i],
  [RISK_REASONS.delete, cmd('git', String.raw`[^;&|\n]*\sclean\b[^;&|\n]*\s-[a-z]*f`)],
  [RISK_REASONS.delete, /\brobocopy\b[^\n]*\/(?:mir|purge)\b/i],
  // Disk commands.
  [RISK_REASONS.disk, cmd('format|diskpart|fdisk|parted|sfdisk|sgdisk|Format-Volume|Clear-Disk|Initialize-Disk|Remove-Partition')],
  [RISK_REASONS.disk, cmd('mkfs(?:\\.\\w+)?|mkswap')],
  [RISK_REASONS.disk, cmd('dd', String.raw`[^;&|\n]*\bof=`)],
  [RISK_REASONS.disk, />\s*\/dev\/(?:sd|nvme|disk|hd)/i],
  [RISK_REASONS.disk, cmd('diskutil', String.raw`\s+(?:erase\w*|partitionDisk)`)],
  // Force pushes and lost history.
  [RISK_REASONS.force_push, cmd('git', String.raw`[^;&|\n]*\spush\b[^;&|\n]*\s(?:-[a-z]*f[a-z]*|--force(?:-with-lease|-if-includes)?(?:=\S*)?|--mirror|--delete|\+[\w./:-]+)(?![\w-])`)],
  [RISK_REASONS.force_push, cmd('git', String.raw`[^;&|\n]*\sreset\b[^;&|\n]*\s--hard\b`)],
  [RISK_REASONS.force_push, cmd('git', String.raw`[^;&|\n]*\s(?:filter-branch|filter-repo)\b`)],
  // Anything piping a download into something that runs it.
  [RISK_REASONS.pipe, /\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n]*\|\s*(?:sudo\s+)?(?:[\w./\\-]*[/\\])?(?:ba|z|da|k|fi)?sh\b/i],
  [RISK_REASONS.pipe, /\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n]*\|\s*(?:sudo\s+)?(?:iex|Invoke-Expression|python3?|node|ruby|perl|pwsh|powershell)\b/i],
  [RISK_REASONS.pipe, /\b(?:iex|Invoke-Expression|eval|source)\b[^\n]*\b(?:curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod|DownloadString)\b/i],
  [RISK_REASONS.pipe, /\b(?:ba|z)?sh\b\s+(?:-c\s+)?["']?(?:<\(|\$\()\s*(?:curl|wget)\b/i],
];

/** Commands that print or move a file's contents; with a credential file in the same command, that is a read of it. */
const READERS = /\b(?:cat|type|less|more|head|tail|bat|strings|xxd|od|base64|grep|rg|findstr|awk|sed|cp|copy|scp|rsync|curl|Get-Content|gc|Select-String|sls|Copy-Item|nano|vim?|notepad|source|openssl|tar|zip|Compress-Archive)\b|<\s*[^\s<]/i;

const SHELL_TOOLS = /^(?:bash|powershell|pwsh|shell|sh|cmd|terminal|run_?command|run_?terminal_?cmd|run_in_terminal|execute_?command)$/i;
const COMMAND_FIELDS = ['command', 'CommandLine', 'commandLine', 'cmd', 'script'];
const PATH_FIELDS = ['file_path', 'filePath', 'path', 'AbsolutePath', 'TargetFile', 'notebook_path', 'pattern', 'glob'];

/** Why this command is high-risk, or null. */
export function riskyCommand(command: string): Risk | null {
  const joined = command.replace(/\\\r?\n/g, ' ');
  for (const [reason, re] of COMMANDS) if (re.test(joined)) return reason;
  return SECRET_FILE.test(joined) && READERS.test(joined) ? RISK_REASONS.secrets : null;
}

/** Why this tool call is high-risk, or null. `input` is the tool's own input, as the PC received it. */
export function riskyTool(tool: string | undefined, input: unknown): Risk | null {
  if (typeof input !== 'object' || input === null) return null;
  const fields = input as Record<string, unknown>;
  const commands = COMMAND_FIELDS.map((k) => fields[k]).filter((v): v is string => typeof v === 'string');
  for (const c of commands) {
    const reason = riskyCommand(c);
    if (reason) return reason;
  }
  if (tool !== undefined && SHELL_TOOLS.test(tool)) return null;
  for (const k of PATH_FIELDS) {
    const v = fields[k];
    if (typeof v === 'string' && SECRET_FILE.test(v)) return RISK_REASONS.secrets;
  }
  return null;
}
