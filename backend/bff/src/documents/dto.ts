import { IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';
import { PageQueryDto } from '../common/pagination';

export class CreateDocumentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  caseId!: string;

  /** Opcional: si no viene, se usa el nombre original del archivo subido. */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  filename?: string;
}

/** Inicio de una subida por partes (`POST /documents/uploads`). El tope de `size` lo aplica el servicio. */
export class StartDocumentUploadDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  caseId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  filename!: string;

  @IsInt()
  @Min(1)
  size!: number;
}

export class ListDocumentsQueryDto extends PageQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  caseId?: string;
}
