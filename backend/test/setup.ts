import { Logger } from '@nestjs/common';

// The worker writes one line per expired hold. Keep the test output readable.
Logger.overrideLogger(['error', 'warn']);
