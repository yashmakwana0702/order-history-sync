import type { FailureClass } from './types';

export class PlatformCallError extends Error {
  constructor(public readonly failureClass: FailureClass, message: string) {
    super(message);
  }
}
