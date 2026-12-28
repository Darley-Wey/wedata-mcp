import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { promisify } from "node:util";

export async function assertPrivateSession(file: string) {
  if (process.platform !== "win32") {
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    return;
  }
  const { stdout } = await promisify(execFile)("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command", `
      $ErrorActionPreference = 'Stop'
      $acl = [System.IO.File]::GetAccessControl($env:WEDATA_PRIVATE_PATH)
      $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
      $rules = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
      if (!$acl.AreAccessRulesProtected) { throw 'Inherited ACL' }
      foreach ($rule in $rules) {
        if ($rule.IsInherited -or $rule.AccessControlType -ne 'Allow' -or
            $rule.FileSystemRights -ne 'FullControl') { throw 'Unexpected access rule' }
        $rule.IdentityReference.Value
      }
      $user
    `,
  ], { windowsHide: true, env: { ...process.env, WEDATA_PRIVATE_PATH: file } });
  const ids = stdout.trim().split(/\r?\n/);
  const current = ids.pop();
  assert.ok(current);
  assert.deepEqual(ids.sort(), [current, "S-1-5-18", "S-1-5-32-544"].sort());
}
