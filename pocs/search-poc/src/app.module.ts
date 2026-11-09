import {
  BadRequestException,
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  HttpCode,
  Injectable,
  Module,
  Post,
  Query,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ElasticsearchSearchAdapter } from './elastic.adapter';
import { MongoSearchAdapter } from './mongo.adapter';
import { OcrCompletedEvent, SearchMode, SearchResponseDto, SuggestResponseDto } from './types';

@Injectable()
export class SearchJwtGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest();
    const authHeader: string | undefined = req.headers['authorization'];
    const expectedToken = process.env.SEARCH_BEARER_TOKEN || 'poc-search-jwt-token';
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException({
        error_code: 'UNAUTHORIZED',
        message: 'Missing or malformed Bearer token for Search Service',
      });
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (token !== expectedToken) {
      throw new UnauthorizedException({
        error_code: 'INVALID_TOKEN',
        message: 'Token rejected by SearchJwtGuard (invalid signature or scope)',
      });
    }
    return true;
  }
}

@Controller('v1')
export class SearchController {
  constructor(
    private readonly esAdapter: ElasticsearchSearchAdapter,
    private readonly mongoAdapter: MongoSearchAdapter,
  ) {}

  @Get('health')
  async health() {
    const esCount = await this.esAdapter.countDocuments().catch(() => -1);
    const mongoCount = await this.mongoAdapter.countDocuments().catch(() => -1);
    return {
      status: esCount >= 0 && mongoCount >= 0 ? 'ok' : 'degraded',
      engines: {
        elasticsearch: { reachable: esCount >= 0, indexed_documents: esCount },
        mongodb: { reachable: mongoCount >= 0, indexed_documents: mongoCount },
      },
    };
  }

  @Get('search')
  @UseGuards(SearchJwtGuard)
  async search(
    @Query('q') q?: string,
    @Query('mode') mode?: SearchMode,
    @Query('engine') engine?: 'elasticsearch' | 'mongodb',
    @Query('document_type') document_type?: string,
    @Query('correspondent') correspondent?: string,
    @Query('tag') tag?: string,
    @Query('date_from') date_from?: string,
    @Query('date_to') date_to?: string,
    @Query('page') page?: string,
    @Query('page_size') page_size?: string,
  ): Promise<SearchResponseDto> {
    const validModes: SearchMode[] = ['fulltext', 'semantic', 'hybrid'];
    const selectedMode: SearchMode = mode || 'fulltext';
    if (!validModes.includes(selectedMode)) {
      throw new BadRequestException({
        error_code: 'INVALID_MODE',
        message: 'mode must be one of: fulltext, semantic, hybrid',
      });
    }
    const params = {
      q,
      mode: selectedMode,
      document_type,
      correspondent,
      tag,
      date_from,
      date_to,
      page: page ? Number(page) : 1,
      page_size: page_size ? Number(page_size) : 10,
    };
    if (engine === 'mongodb') {
      return this.mongoAdapter.search(params);
    }
    return this.esAdapter.search(params);
  }

  @Get('suggest')
  @UseGuards(SearchJwtGuard)
  async suggest(
    @Query('prefix') prefix?: string,
    @Query('engine') engine?: 'elasticsearch' | 'mongodb',
    @Query('limit') limit?: string,
  ): Promise<SuggestResponseDto> {
    if (!prefix || prefix.trim().length < 2) {
      throw new BadRequestException({
        error_code: 'INVALID_PREFIX',
        message: 'prefix query parameter (min 2 chars) is required',
      });
    }
    const maxItems = limit ? Math.min(20, Math.max(1, Number(limit))) : 5;
    if (engine === 'mongodb') {
      return this.mongoAdapter.suggest(prefix, maxItems);
    }
    return this.esAdapter.suggest(prefix, maxItems);
  }

  @Post('events/ocr-completed')
  @HttpCode(202)
  @UseGuards(SearchJwtGuard)
  async ingestOcrCompletedEvent(@Body() event: OcrCompletedEvent) {
    if (!event?.payload?.external_reference || !event?.payload?.job_id) {
      throw new BadRequestException({
        error_code: 'INVALID_EVENT_PAYLOAD',
        message: 'OcrCompleted event requires payload.external_reference and payload.job_id',
      });
    }
    await Promise.all([
      this.esAdapter.indexEventIdempotent(event, true),
      this.mongoAdapter.indexEventIdempotent(event),
    ]);
    return {
      status: 'INDEXED',
      document_id: event.payload.external_reference,
      event_id: event.event_id,
    };
  }
}

@Module({
  controllers: [SearchController],
  providers: [
    SearchJwtGuard,
    { provide: ElasticsearchSearchAdapter, useFactory: () => new ElasticsearchSearchAdapter() },
    { provide: MongoSearchAdapter, useFactory: () => new MongoSearchAdapter() },
  ],
})
export class SearchPocAppModule {}
