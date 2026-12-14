// Feed only our own fixture here. The app itself reads ZIPs in memory.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect } from "vitest";

const explorer = String.raw`
$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject Shell.Application
$zip = $shell.NameSpace($env:MOON_TEST_ZIP)
$dest = $shell.NameSpace($env:MOON_TEST_EXPANDED)
if ($null -eq $zip -or $null -eq $dest) { throw 'Windows Shell could not open the fixture.' }
$dest.CopyHere($zip.Items(), 0x614)
# Shell operations may finish asynchronously.
$timer = [Diagnostics.Stopwatch]::StartNew()
do {
  Start-Sleep -Milliseconds 100
  $files = @(Get-ChildItem -LiteralPath $env:MOON_TEST_EXPANDED -Recurse -File)
  if ($timer.Elapsed.TotalSeconds -gt 25) {
    throw "Windows Shell unpacked $($files.Count) of $env:MOON_TEST_COUNT files."
  }
} until ($files.Count -eq [int]$env:MOON_TEST_COUNT -and !($files | Where-Object Length -eq 0))
`;

export function extractFixture(zip: string, files: ReadonlyMap<string, Uint8Array>) {
  const dest = path.join(path.dirname(zip), "expanded");
  mkdirSync(dest);
  if (process.platform === "win32") {
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", explorer],
      {
        timeout: 35_000,
        env: {
          ...process.env,
          MOON_TEST_ZIP: zip,
          MOON_TEST_EXPANDED: dest,
          MOON_TEST_COUNT: String(files.size),
        },
      },
    );
  } else if (process.platform === "darwin") {
    execFileSync("ditto", ["-x", "-k", zip, dest], { timeout: 20_000 });
  } else {
    execFileSync("unzip", ["-qq", zip, "-d", dest], { timeout: 20_000 });
  }
  for (const [name, data] of files) {
    const fromDisk = readFileSync(path.join(dest, name));
    expect(fromDisk.equals(data), name).toBe(true);
    // APFS accepts both forms. Use the other form to look up every accented name.
    if (process.platform === "darwin" && name.normalize("NFD") !== name)
      expect(readFileSync(path.join(dest, name.normalize("NFD"))).equals(data), name).toBe(true);
  }
}
