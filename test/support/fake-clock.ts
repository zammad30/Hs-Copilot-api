import { Clock } from "../../src/common/time/clock.js";

const DEFAULT_START = "2026-01-01T00:00:00.000Z";

// A Clock that only moves when the test says so. Provide it with
// { provide: Clock, useValue: new FakeClock() }.
export class FakeClock extends Clock {
  #current: Date;

  constructor(start: Date | string = DEFAULT_START) {
    super();
    this.#current = FakeClock.#validDate(new Date(start));
  }

  static #validDate(date: Date): Date {
    if (Number.isNaN(date.getTime())) {
      throw new RangeError("FakeClock needs a valid date");
    }
    return date;
  }

  // A copy, so a caller cannot change the fake's time by mutating the result.
  override now(): Date {
    return new Date(this.#current);
  }

  set(date: Date): void {
    this.#current = FakeClock.#validDate(new Date(date));
  }

  advance(milliseconds: number): void {
    if (!Number.isFinite(milliseconds)) {
      throw new RangeError("FakeClock.advance needs a finite number of milliseconds");
    }
    this.#current = new Date(this.#current.getTime() + milliseconds);
  }
}
