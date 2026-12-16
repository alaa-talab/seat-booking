import { Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { env } from './config';
import { Database } from './db/database';
import { Releases } from './releases/releases';

@Injectable()
class CloseDatabase implements OnApplicationShutdown {
  constructor(private readonly db: Database) {}
  onApplicationShutdown = () => this.db.close();
}

/** What the API and the worker share. */
@Module({
  providers: [{ provide: Database, useFactory: () => new Database(env.databaseUrl()) }, CloseDatabase, Releases],
  exports: [Database, Releases],
})
export class CoreModule {}
