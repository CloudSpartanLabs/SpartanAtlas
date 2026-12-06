// The environment a started program gets. Two variables can hold a credential:
// SPARTANATLAS_CLIENT_SECRET (read by discovery, which is PowerShell and is never
// started from here) and SPARTANATLAS_API_TOKEN (read once by `serve`). Nothing this
// program starts needs either: not the diagram engine, not a browser, not PowerShell,
// not a step of `run`. So nothing it starts inherits them.

export const SECRET_ENV = Object.freeze(['SPARTANATLAS_CLIENT_SECRET', 'SPARTANATLAS_API_TOKEN']);

const isSecret = (name) => SECRET_ENV.includes(String(name).toUpperCase());

/** A copy of the environment without the credential variables, with `extra` added. */
export function childEnv(extra = {}, env = process.env) {
  return { ...Object.fromEntries(Object.entries(env).filter(([name]) => !isSecret(name))), ...extra };
}

/**
 * Remove the credential variables from this process, at the start of a command.
 * `keep` names the ones the command still has to read (serve reads the token, then removes it).
 */
export function forgetSecrets({ keep = [] } = {}, env = process.env) {
  for (const name of Object.keys(env)) if (isSecret(name) && !keep.includes(name.toUpperCase())) delete env[name];
}
