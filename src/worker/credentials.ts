import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";

export function readProviderKey(path: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.mode & 0o077 ||
      stat.size > 4096 ||
      stat.uid !== process.getuid?.()
    )
      throw new Error("Invalid credential file");
    const key = readFileSync(fd, "utf8").trim();
    if (!/^[!-~]+$/u.test(key)) throw new Error("Invalid credential");
    return key;
  } catch {
    throw new Error(
      "Provider key file must be a private regular file owned by the worker",
    );
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
