// A handler returns NEXT when the request is not one of its routes; route() then tries the next handler.
export const NEXT = Symbol('next route');
