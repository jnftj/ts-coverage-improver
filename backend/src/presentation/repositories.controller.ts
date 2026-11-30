import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import type { ActivityRequest, FilePageRequest } from '../application/dashboard';
import { Problem } from '../domain/errors';
import {
  ActivityPagePipe,
  CoveragePagePipe,
  ImprovementPipe,
  ResolutionPipe,
  type ImprovementRequest,
  type ResolutionRequest,
} from './request.pipes';
import { DIRECTORY_ACCESS, type DirectoryAccess } from './tokens';

@Controller('api/repositories')
export class RepositoriesController {
  constructor(@Inject(DIRECTORY_ACCESS) private readonly directory: DirectoryAccess) {}

  @Get()
  list() {
    return this.directory().list();
  }

  @Post()
  add(@Body('url') url: unknown) {
    return this.directory().add(url);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id') id: string) {
    this.directory().remove(id);
  }

  @Get(':id/coverage')
  coverage(@Param('id') id: string, @Query(CoveragePagePipe) page: FilePageRequest) {
    const directory = this.directory();
    const status = directory.service(id).status(page);
    return directory.syncSettings ? { ...status, syncSettings: directory.syncSettings } : status;
  }

  @Get(':id/activity')
  activity(@Param('id') id: string, @Query(ActivityPagePipe) page: ActivityRequest) {
    return this.directory().service(id).activity(page);
  }

  @Put(':id/coverage-target')
  setCoverageTarget(@Param('id') id: string, @Body('threshold') threshold: unknown) {
    return this.directory().service(id).setCoverageTarget(threshold);
  }

  @Post(':id/scans')
  @HttpCode(202)
  scan(@Param('id') id: string, @Body('force') force: unknown) {
    if (force !== undefined && typeof force !== 'boolean')
      throw new Problem('invalid', 'Supply force as a boolean.');
    return {
      jobId: this.directory()
        .service(id)
        .scan(force === true).id,
    };
  }

  @Post(':id/improvements')
  @HttpCode(202)
  improve(@Param('id') id: string, @Body(ImprovementPipe) input: ImprovementRequest) {
    return {
      jobId: this.directory().service(id).improve(input.scanId, input.path, input.dryRun).id,
    };
  }

  @Post(':id/resolutions')
  @HttpCode(202)
  resolve(@Param('id') id: string, @Body(ResolutionPipe) input: ResolutionRequest) {
    return { jobId: this.directory().service(id).resolve(input.scanId, input.path, input.url).id };
  }
}
