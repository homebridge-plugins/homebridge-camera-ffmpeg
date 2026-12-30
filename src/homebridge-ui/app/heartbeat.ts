/**
 * The page's side of a heartbeat: it tells the server that the page still shows what the server
 * runs for it, and from the answers the page learns whether the server still runs it.
 */

/** This many failed answers in a row mean that the server is gone. */
export const MAX_FAILED = 3
/** The server ends what it runs when it has heard nothing for this long, so the page does too. */
export const UNANSWERED_MS = 15_000

/** Follows the answers to one heartbeat, and says once when what it stands for no longer runs. */
export class Heartbeat {
  private failed = 0
  private answeredAt: number
  private over = false

  constructor(private readonly onLost: () => void, private readonly now: () => number = () => performance.now()) {
    this.answeredAt = now()
  }

  /** One beat's answer: whether the server still runs it; undefined when it gave none. */
  follow(answer: Promise<boolean | undefined>): void {
    answer.catch(() => undefined).then((running) => {
      if (running === undefined) {
        this.failed += 1
        if (this.failed >= MAX_FAILED) {
          this.lost()
        }
        return
      }
      this.failed = 0
      this.answeredAt = this.now()
      if (!running) {
        this.lost()
      }
    })
    // While the connection is down, a request can wait for it instead of failing.
    if (this.now() - this.answeredAt > UNANSWERED_MS) {
      this.lost()
    }
  }

  private lost(): void {
    if (!this.over) {
      this.over = true
      this.onLost()
    }
  }
}
