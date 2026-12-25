/** Types for the feed proxy, so the unit suite can drive its handler in Node. */
declare const worker: {
  fetch(request: Request, env?: { EXTRA_ORIGINS?: string }): Promise<Response>;
};

export default worker;
