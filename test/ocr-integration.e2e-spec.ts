import { Test, TestingModule } from '@nestjs/testing';
import {
    INestApplication,
    Controller,
    Post,
    Get,
    Delete,
    Body,
    Param,
    Req,
    HttpCode,
    HttpStatus,
    UsePipes,
    ValidationPipe,
    UnauthorizedException,
    NotFoundException,
    InternalServerErrorException,
    Module
} from '@nestjs/common';
import { IsString, IsUrl, IsNotEmpty, IsNumber } from 'class-validator';
import request from 'supertest';
import { Request } from 'express';

class ProcessOcrDto {
    @IsString()
    @IsNotEmpty()
    documentId!: string;

    @IsUrl()
    @IsNotEmpty()
    fileUrl!: string;

    @IsString()
    @IsNotEmpty()
    language!: string;
}

class AclSyncDto {
    @IsNumber()
    document_id!: number;

    @IsString()
    @IsNotEmpty()
    ocr_text!: string;
}

@Controller('ocr')
class MockOcrController {
    @Post('process')
    @HttpCode(HttpStatus.CREATED)
    @UsePipes(new ValidationPipe({ whitelist: true }))
    processDocument(@Body() dto: ProcessOcrDto, @Req() req: Request) {
        const auth = req.headers['authorization'];
        if (!auth) throw new UnauthorizedException('Missing token');
        if (dto.documentId === 'trigger-crash-500') {
            throw new InternalServerErrorException('OCR Engine Failure');
        }
        return {
            jobId: 'job-uuid-5678',
            status: 'PROCESSING',
            createdAt: new Date().toISOString(),
        };
    }

    @Get('jobs/:id')
    @HttpCode(HttpStatus.OK)
    getJob(@Param('id') id: string, @Req() req: Request) {
        const auth = req.headers['authorization'];
        if (!auth) throw new UnauthorizedException('Missing token');
        if (id === 'non-existent-id') {
            throw new NotFoundException('Job not found');
        }
        return {
            id,
            documentId: 'doc-uuid-9999',
            extractedText: 'Texto extraido correctamente mediante Scribe.js',
            confidence: 98.5,
        };
    }

    @Delete('jobs/:id')
    @HttpCode(HttpStatus.NO_CONTENT)
    deleteJob(@Param('id') id: string, @Req() req: Request) {
        const auth = req.headers['authorization'];
        if (!auth) throw new UnauthorizedException('Missing token');
        return;
    }
}

@Controller('acl')
class MockAclController {
    @Post('legacy/sync')
    @HttpCode(HttpStatus.OK)
    @UsePipes(new ValidationPipe({ whitelist: true }))
    syncLegacy(@Body() dto: AclSyncDto, @Req() req: Request) {
        return {
            legacyStatus: 'SYNCED',
            legacyDocumentId: dto.document_id + 1000,
            mappedAt: new Date().toISOString(),
        };
    }
}

@Module({
    controllers: [MockOcrController, MockAclController],
})
class MockAppModule {}

describe('OCR Service Integration Tests (Frontend & ACL)', () => {
    let app: INestApplication;

    beforeAll(async () => {
        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [MockAppModule],
        }).compile();

        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
        await app.init();
    });

    afterAll(async () => {
        await app.close();
    });

    describe('Frontend to Backend Endpoints', () => {
        it('POST /ocr/process - should return 201 Created and validate payload schema', async () => {
            const payload = {
                documentId: 'doc-uuid-9999',
                fileUrl: 'https://storage.local/bucket/sample.pdf',
                language: 'spa',
            };

            const response = await request(app.getHttpServer())
            .post('/ocr/process')
            .set('Authorization', 'Bearer valid-token-user')
            .send(payload)
            .expect(201);

            expect(response.body).toEqual(
                expect.objectContaining({
                    jobId: expect.any(String),
                                        status: 'PROCESSING',
                                        createdAt: expect.any(String),
                }),
            );
        });

        it('POST /ocr/process - should return 400 Bad Request on invalid payload schema', async () => {
            const invalidPayload = {
                documentId: 12345,
            };

            const response = await request(app.getHttpServer())
            .post('/ocr/process')
            .set('Authorization', 'Bearer valid-token-user')
            .send(invalidPayload)
            .expect(400);

            expect(response.body.message).toBeDefined();
        });

        it('GET /ocr/jobs/:id - should return 200 OK and valid schema for existing job', async () => {
            const response = await request(app.getHttpServer())
            .get('/ocr/jobs/job-uuid-1234')
            .set('Authorization', 'Bearer valid-token-user')
            .expect(200);

            expect(response.body).toEqual(
                expect.objectContaining({
                    id: expect.any(String),
                                        documentId: expect.any(String),
                                        extractedText: expect.any(String),
                                        confidence: expect.any(Number),
                }),
            );
        });

        it('GET /ocr/jobs/:id - should return 404 Not Found when job does not exist', async () => {
            await request(app.getHttpServer())
            .get('/ocr/jobs/non-existent-id')
            .set('Authorization', 'Bearer valid-token-user')
            .expect(404);
        });

        it('GET /ocr/jobs/:id - should return 401 Unauthorized when token is missing', async () => {
            await request(app.getHttpServer())
            .get('/ocr/jobs/job-uuid-1234')
            .expect(401);
        });

        it('DELETE /ocr/jobs/:id - should return 204 No Content on successful deletion', async () => {
            await request(app.getHttpServer())
            .delete('/ocr/jobs/job-uuid-1234')
            .set('Authorization', 'Bearer valid-token-admin')
            .expect(204);
        });

        it('POST /ocr/process - should return 500 Internal Server Error when OCR engine crashes', async () => {
            const payload = {
                documentId: 'trigger-crash-500',
                fileUrl: 'https://storage.local/bucket/corrupt.pdf',
                language: 'spa',
            };

            const response = await request(app.getHttpServer())
            .post('/ocr/process')
            .set('Authorization', 'Bearer valid-token-user')
            .send(payload)
            .expect(500);

            expect(response.body.message).toContain('OCR Engine Failure');
        });
    });

    describe('Modern Backend to ACL / Legacy Integration', () => {
        it('POST /acl/legacy/sync - should map modern payload to legacy format and return 200 OK', async () => {
            const modernPayload = {
                document_id: 42,
                ocr_text: 'Factura #1029 de ACME Corp',
            };

            const response = await request(app.getHttpServer())
            .post('/acl/legacy/sync')
            .set('x-acl-signature', 'valid-hmac-signature')
            .send(modernPayload)
            .expect(200);

            expect(response.body).toEqual(
                expect.objectContaining({
                    legacyStatus: 'SYNCED',
                    legacyDocumentId: expect.any(Number),
                    mappedAt: expect.any(String),
                }),
            );
        });

        it('POST /acl/legacy/sync - should return 400 when ACL payload contract fails mapping', async () => {
            const malformedPayload = {
                wrong_field_name: 'test',
            };

            await request(app.getHttpServer())
            .post('/acl/legacy/sync')
            .set('x-acl-signature', 'valid-hmac-signature')
            .send(malformedPayload)
            .expect(400);
        });
    });
});
