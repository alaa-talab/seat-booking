import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { CoreModule } from './core.module';
import { Offers } from './waitlist/offers';
import { Worker } from './worker/worker';

@Module({ imports: [CoreModule], providers: [Worker, Offers] })
class WorkerModule {}

async function main() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  const worker = app.get(Worker);
  worker.start();
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, async () => {
      await worker.stop();
      await app.close();
      process.exit(0);
    });
  }
}

void main();
