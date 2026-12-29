// Calls in both directions between the window process and the server process.
// Each side offers some functions and calls those of the other.

/** `port`: { on(message), post(message) }. -> { call(name, ...args), close(reason) } */
export function wire(port, offers) {
  const open = new Map(); // id -> the call that waits for an answer
  let next = 1;
  port.on(async ({ id, name, args, result, error, isAnswer }) => {
    if (isAnswer) {
      const waiting = open.get(id);
      open.delete(id);
      return error === undefined ? waiting?.resolve(result) : waiting?.reject(new Error(error));
    }
    try {
      if (!Object.hasOwn(offers, name)) throw new Error(`Nothing is called "${name}" here.`);
      port.post({ id, isAnswer: true, result: await offers[name](...args) });
    } catch (problem) {
      port.post({ id, isAnswer: true, error: problem.message });
    }
  });
  return {
    call: (name, ...args) =>
      new Promise((resolve, reject) => {
        const id = next++;
        open.set(id, { resolve, reject });
        port.post({ id, name, args });
      }),
    /** The other side is gone, so nothing will be answered any more. */
    close(reason) {
      for (const { reject } of open.values()) reject(new Error(reason));
      open.clear();
    },
  };
}
