import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
  Logger,
} from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { MetricsService } from '../../metrics/metrics.service';

@Injectable()
export class LoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger('HTTP');

  constructor(private readonly metrics: MetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const { method, url } = req;
    const requestId = req.headers['x-request-id'] ?? crypto.randomUUID();
    const tenantId = req.user?.tenantId ?? '-';
    const userId = req.user?.sub ?? '-';
    const start = Date.now();

    req.requestId = requestId;

    return next.handle().pipe(
      tap({
        next: () => {
          const ms = Date.now() - start;
          const res = context.switchToHttp().getResponse();
          const status = res.statusCode;
          this.logger.log(
            `${method} ${url} ${status} ${ms}ms tenant=${tenantId} user=${userId} req=${requestId}`,
          );
          this.metrics.httpDuration.observe(
            { method, route: url, status: String(status) },
            ms / 1000,
          );
        },
        error: (err) => {
          const ms = Date.now() - start;
          this.logger.warn(
            `${method} ${url} ERR ${ms}ms tenant=${tenantId} user=${userId} req=${requestId} error=${err.message}`,
          );
          this.metrics.httpDuration.observe(
            { method, route: url, status: 'error' },
            ms / 1000,
          );
        },
      }),
    );
  }
}
