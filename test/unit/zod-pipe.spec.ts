import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../../src/shared/validation/zod-pipe';

describe('ZodPipe', () => {
  const schema = z.object({ name: z.string(), age: z.number() });
  const pipe = new ZodPipe(schema);

  it('passes valid body', () => {
    expect(pipe.transform({ name: 'Alice', age: 30 })).toEqual({ name: 'Alice', age: 30 });
  });
  it('throws on invalid type', () => {
    expect(() => pipe.transform({ name: 'Alice', age: 'thirty' })).toThrow(BadRequestException);
  });
  it('throws on missing field', () => {
    expect(() => pipe.transform({ name: 'Alice' })).toThrow(BadRequestException);
  });
});
