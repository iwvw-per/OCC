export interface ServerAuth {
  username: string
  password: string
  token?: string
}

export function makeBasicAuthHeader(auth: ServerAuth): string {
  return 'Basic ' + btoa(`${auth.username}:${auth.password}`)
}

export function makeAuthHeader(auth: ServerAuth): string {
  if (auth.token) {
    return `Bearer ${auth.token}`
  }
  return makeBasicAuthHeader(auth)
}
