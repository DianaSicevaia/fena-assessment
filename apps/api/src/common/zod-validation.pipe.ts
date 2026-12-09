import { PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';

/** Parses a request part with a Zod schema; a ZodError is turned into 400 by the filter. */
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    return this.schema.parse(value);
  }
}
