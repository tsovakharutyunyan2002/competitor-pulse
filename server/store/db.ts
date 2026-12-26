import postgres from 'postgres';

export type Db = postgres.Sql;
export type Tx = postgres.TransactionSql;

export const connect = (url: string): Db => postgres(url, { onnotice: () => {} });
