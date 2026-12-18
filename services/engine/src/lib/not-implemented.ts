/** Marks work still to do. Spec tests written with it.fails() pass until the code exists. */
export class NotImplementedError extends Error {
  override name = "NotImplementedError";
}

export function notImplemented(what: string): never {
  throw new NotImplementedError(`${what} is not implemented yet`);
}
