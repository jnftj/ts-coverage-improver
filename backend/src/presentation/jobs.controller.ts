import type { VerifiedTestPreview } from '@tscoverage/contract';
import { Controller, Delete, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { publicJob } from '../application/service';
import { Problem } from '../domain/errors';
import { DIRECTORY_ACCESS, type DirectoryAccess } from './tokens';

@Controller('api/jobs')
export class JobsController {
  constructor(@Inject(DIRECTORY_ACCESS) private readonly directory: DirectoryAccess) {}

  @Get(':id')
  job(@Param('id') id: string) {
    const job = this.directory().job(id);
    return { ...publicJob(job), ...(job.detail && { detail: job.detail }) };
  }

  @Delete(':id')
  @HttpCode(204)
  cancel(@Param('id') id: string) {
    this.directory().cancel(id);
  }

  @Post(':id/publish')
  @HttpCode(202)
  publish(@Param('id') id: string) {
    return this.directory().publishPreview(id);
  }

  @Get(':id/preview')
  preview(@Param('id') id: string): VerifiedTestPreview {
    const job = this.directory().job(id);
    if (job.stage !== 'preview ready' || !job.artifact)
      throw new Problem('missing', 'Test preview is unavailable');
    return job.artifact;
  }
}
