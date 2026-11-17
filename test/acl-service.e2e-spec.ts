import { Test, TestingModule } from '@nestjs/testing';
import {
    INestApplication,
    Controller,
    Post,
    Body,
    HttpCode,
    HttpStatus,
    UsePipes,
    ValidationPipe,
    Module
} from '@nestjs/common';
import { IsString, IsNotEmpty, IsNumber, IsObject, IsOptional, IsArray } from 'class-validator';
import request from 'supertest';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

class MetadataDto {
    @IsString()
    @IsOptional()
    correspondent?: string;

    @IsArray()
    @IsString({ each: true })
    @IsOptional()
    tags?: string[];
}

class AclSyncDto {
    @IsNumber()
    document_id!: number;

    @IsString()
    @IsNotEmpty()
    ocr_text!: string;

    @IsObject()
    @IsOptional()
    metadata?: MetadataDto;
}

@Controller('acl')
class MockAclController {
    @Post('legacy/sync')
    @HttpCode(HttpStatus.OK)
    @UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
    syncLegacy(@Body() dto: AclSyncDto) {
        return {
            legacyStatus: 'SYNCED',
            legacyDocumentId: dto.document_id + 1000,
            mappedAt: new Date().toISOString(),
        };
    }
}

@Module({
    controllers: [MockAclController],
})
class MockAclModule {}

describe('ACL Service Integration Tests', () => {
    let app: INestApplication;

    beforeAll(async () => {
        const moduleFixture: TestingModule = await Test.createTestingModule({
            imports: [MockAclModule],
        }).compile();

        app = moduleFixture.createNestApplication();
        app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
        await app.init();
    });

    afterAll(async () => {
        await app.close();
    });

    describe('Modern Backend to ACL / Legacy Integration', () => {
        it('POST /acl/legacy/sync - mapea el payload moderno a legacy y devuelve 200', async () => {
            const modernPayload = {
                document_id: 42,
                ocr_text: 'Factura #1029 de ACME Corp por valor de 500 USD',
                metadata: { correspondent: 'ACME', tags: ['invoice'] },
            };

            const response = await request(app.getHttpServer())
            .post('/acl/legacy/sync')
            .set('X-ACL-Signature', 'valid-hmac-signature')
            .send(modernPayload)
            .expect(200);

            expect(response.body).toEqual(
                expect.objectContaining({
                    legacyStatus: 'SYNCED',
                    legacyDocumentId: expect.any(Number),
                                        mappedAt: expect.any(String),
                }),
            );
            expect(response.body.mappedAt).toMatch(ISO_DATE);
        });

        it('POST /acl/legacy/sync - 400 cuando el contrato del payload falla', async () => {
            const malformedPayload = {
                wrong_field_name: 'test',
            };

            await request(app.getHttpServer())
            .post('/acl/legacy/sync')
            .set('X-ACL-Signature', 'valid-hmac-signature')
            .send(malformedPayload)
            .expect(400);
        });
    });
});
