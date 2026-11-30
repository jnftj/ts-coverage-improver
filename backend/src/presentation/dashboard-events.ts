import { Controller, Inject, MessageEvent, OnModuleDestroy, Sse } from '@nestjs/common';
import { map, Observable, ReplaySubject, shareReplay, takeUntil } from 'rxjs';

export class DashboardEvents implements OnModuleDestroy {
  private readonly shutdown = new ReplaySubject<void>(1);
  readonly messages: Observable<MessageEvent>;

  constructor(changes: Observable<void>) {
    this.messages = changes.pipe(
      takeUntil(this.shutdown),
      map(() => ({ data: 'refresh' })),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
  }

  onModuleDestroy() {
    this.shutdown.next();
    this.shutdown.complete();
  }
}

@Controller('api/dashboard')
export class DashboardEventsController {
  constructor(@Inject(DashboardEvents) private readonly events: DashboardEvents) {}

  @Sse('events')
  eventsStream() {
    return this.events.messages;
  }
}
