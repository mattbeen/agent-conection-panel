import { RunsService } from '../../src/runs/runs.service';
import * as schema from '../../src/db/schema';

describe('RunsService preferences metric', () => {
  const makeService = (opts?: { preferencesResult?: unknown[]; preferencesError?: Error }) => {
    const insertValues = jest.fn().mockResolvedValue(undefined);
    const publish = jest.fn().mockResolvedValue(undefined);
    const prefInc = jest.fn();

    const db = {
      insert: jest.fn().mockReturnValue({ values: insertValues }),
      select: jest.fn().mockImplementation(() => ({
        from: (table: unknown) => {
          if (table === schema.userPreferences) {
            return {
              where: () => ({
                orderBy: () => (
                  opts?.preferencesError
                    ? Promise.reject(opts.preferencesError)
                    : Promise.resolve(opts?.preferencesResult ?? [])
                ),
              }),
            };
          }
          throw new Error('Unexpected table in select().from()');
        },
      })),
    } as any;

    const kafka = { publish } as any;
    const metrics = {
      runTransitions: { inc: jest.fn() },
      runStartedFromCheckpoint: { inc: jest.fn() },
      runRedoTotal: { inc: jest.fn() },
      runRedoBranchTotal: { inc: jest.fn() },
      checkpointValidationFailed: { inc: jest.fn() },
      preferencesLoadedPerRun: { inc: prefInc },
    } as any;
    const threads = {} as any;
    const config = {
      get: jest.fn((key: string, fallback?: string) => fallback),
    } as any;

    const service = new RunsService(db, kafka, metrics, threads, config);
    return { service, prefInc, publish, insertValues };
  };

  it('increments preferencesLoadedPerRun when preferences load succeeds', async () => {
    const { service, prefInc } = makeService({ preferencesResult: [] });

    await service.create('tenant_1', 'user_1', 'thread_1', 'hello', 'swarm');

    expect(prefInc).toHaveBeenCalledTimes(1);
  });

  it('does not increment preferencesLoadedPerRun when preferences load fails', async () => {
    const { service, prefInc } = makeService({ preferencesError: new Error('db error') });

    await service.create('tenant_1', 'user_1', 'thread_1', 'hello', 'swarm');

    expect(prefInc).not.toHaveBeenCalled();
  });
});
