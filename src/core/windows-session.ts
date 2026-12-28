import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// Supply the protected DACL at creation so even the temporary file never
// inherits permissions from a shared parent directory.
const createPrivateFile = `
$ErrorActionPreference = 'Stop'
$acl = [System.Security.AccessControl.FileSecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
foreach ($id in @($user.Value, 'S-1-5-18', 'S-1-5-32-544')) {
  $sid = [System.Security.Principal.SecurityIdentifier]::new($id)
  $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new(
    $sid, 'FullControl', 'Allow'))
}
$stream = [System.IO.FileStream]::new($env:WEDATA_PRIVATE_PATH, 'CreateNew',
  [System.Security.AccessControl.FileSystemRights]::FullControl, 'None',
  4096, 'None', $acl)
$stream.Dispose()
`;

export async function createPrivateWindowsFile(file: string): Promise<void> {
  const root = process.env.SystemRoot ?? "C:\\Windows";
  await run(
    path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", createPrivateFile],
    {
      windowsHide: true,
      env: { SystemRoot: root, WEDATA_PRIVATE_PATH: path.resolve(file) },
    },
  );
}
