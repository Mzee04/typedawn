// Prints (never installs) a launchd plist that runs `typedawn tick` every 15 minutes, and the launchctl commands.
// usage: node scripts/install-schedule.ts [--label <label>]
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";

const LABEL = "com.typedawn.tick";

function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export interface PlistOptions {
  label?: string;
  root: string;
  node?: string;
  path?: string;
  uid?: number;
}

export function buildPlist(options: PlistOptions): string {
  const root = resolve(options.root);
  const node = options.node ?? process.execPath;
  const path = options.path ?? [dirname(node), `${homedir()}/.local/bin`, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].join(":");
  const label = options.label ?? LABEL;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(node)}</string>
    <string>${escapeXml(`${root}/src/cli.ts`)}</string>
    <string>tick</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(root)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escapeXml(path)}</string>
  </dict>
  <key>StartInterval</key>
  <integer>900</integer>
  <key>RunAtLoad</key>
  <false/>
  <key>StandardOutPath</key>
  <string>${escapeXml(`${root}/runs/tick.out.log`)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(`${root}/runs/tick.err.log`)}</string>
</dict>
</plist>
`;
}

export function launchctlCommands(label: string, plistPath: string, uid: number): string[] {
  return [
    `launchctl bootstrap gui/${uid} ${plistPath}`,
    `launchctl bootout gui/${uid}/${label}`,
  ];
}

if (import.meta.main) {
  const at = process.argv.indexOf("--label");
  const label = at === -1 ? LABEL : (process.argv[at + 1] ?? LABEL);
  const plistPath = `${homedir()}/Library/LaunchAgents/${label}.plist`;
  const [load, unload] = launchctlCommands(label, plistPath, process.getuid?.() ?? 501);
  process.stdout.write(buildPlist({ root: process.cwd(), label }));
  process.stderr.write(
    [
      "",
      `Nothing was installed. To install: save the plist above as ${plistPath}, then`,
      `  load:   ${load}`,
      `  unload: ${unload}`,
      "",
    ].join("\n"),
  );
}
