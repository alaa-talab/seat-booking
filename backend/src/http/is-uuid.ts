/** Ids come from the URL. PostgreSQL would answer a wrong one with an error, so check first. */
export const isUuid = (id: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
