export function loopbackUrl(value: string) {
  const url = new URL(value);
  if (
    url.hostname !== "127.0.0.1" ||
    url.protocol !== "http:" ||
    url.username ||
    url.password
  ) {
    throw new Error("Chamber Memory requires an HTTP loopback URL");
  }
  return url;
}

export function memoryClient(url: URL, token: string) {
  return async (
    path: string,
    body?: unknown,
    timeout = 200,
  ): Promise<unknown> => {
    const response = await fetch(new URL(`/v1/${path}`, url), {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok)
      throw new Error(`Memory request failed (${response.status})`);
    return response.json();
  };
}
