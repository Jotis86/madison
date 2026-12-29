// The model that Claude Code uses when nobody chose one, by its name, for the model button of the chat box. Claude Code itself says it: at the
// start check (agent.ts probeConnectors, with no call to a model), and at the start of each chat on the default. It can depend on the login, so
// what one login said does not count for another.
import type { LoginReport } from './login.ts'

export class ClaudeDefault {
  private login: () => Pick<LoginReport, 'kind' | 'plan'>
  private known: { model: string; login: string } | null = null

  constructor(login: () => Pick<LoginReport, 'kind' | 'plan'>) {
    this.login = login
  }

  /** Claude Code said it. */
  learned(model: string): void {
    this.known = { model, login: this.loginNow() }
  }

  /** Null: not known with the login of now. */
  get model(): string | null {
    return this.known?.login === this.loginNow() ? this.known.model : null
  }

  private loginNow(): string {
    const { kind, plan } = this.login()
    return `${kind ?? ''} ${plan ?? ''}`
  }
}
