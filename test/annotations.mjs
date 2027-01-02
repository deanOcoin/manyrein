// On GitHub, every failed test shows up on the page of the run, without opening the log.
import { inspect } from "node:util";

const LONGEST = 3000;
const message = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const property = (text) => message(text).replaceAll(":", "%3A").replaceAll(",", "%2C");

export default async function* (events) {
  for await (const { type, data } of events) {
    const error = data?.details?.error;
    if (type !== "test:fail" || !error || data.todo || error.failureType === "subtestsFailed") continue;
    const file = (data.file ?? "").replaceAll("\\", "/").replace(/^.*\/(?=test\/)/, "");
    const text = inspect(error.cause ?? error, { colors: false }).slice(0, LONGEST);
    yield `\n::error file=${property(file)},line=${data.line ?? 1},title=${property(data.name)}::${message(text)}\n`;
  }
}
