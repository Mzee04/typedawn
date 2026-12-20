/**
 * Omega 1.5.0 encrypts its subagent session store by default (`omega-encrypted-store v2 aes-256-gcm`, key in the
 * user's key file) and then refuses a plain file next to the `.encrypted` marker. `runs/` is committed for the
 * judges, who do not have the key, so every store TypeDawn writes there must be plain. TypeDawn's own process
 * turns encryption off, and `exec` passes the variable on to the children it starts (the `omega` CLI).
 * `typedawn check-run` verifies afterwards that nothing in a night's folder is encrypted.
 */
export function usePlainStores(env: NodeJS.ProcessEnv = process.env): void {
  env["OMEGA_STORE_ENCRYPTION"] = "off";
}
