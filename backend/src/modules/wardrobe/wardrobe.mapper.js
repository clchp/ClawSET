'use strict';

function toIsoUtc(value) {
  if (!value) {
    return null;
  }
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toCategoryDto(row) {
  return {
    id: String(row.id),
    code: row.codigo,
    name: row.nombre,
    outfitRole: row.rol_outfit,
  };
}

function toSubcategoryDto(row) {
  const isDefault = Boolean(row.es_predeterminada);
  return {
    id: String(row.id),
    categoryId: String(row.categoria_id),
    name: row.nombre,
    isDefault,
    isCustom: !isDefault,
  };
}

function toTempUploadDto(row) {
  const uploadId = String(row.id);
  return {
    uploadId,
    mimeType: row.mime_type,
    sizeBytes: Number(row.tamano_bytes),
    expiresAt: toIsoUtc(row.fecha_expiracion),
    imageUrl: `/api/v1/uploads/garments/${uploadId}/image`,
  };
}

function toGarmentDto(row, { includeAiAttributes = false } = {}) {
  const id = String(row.id);
  const dto = {
    id,
    name: row.nombre,
    description: row.descripcion ?? null,
    categoryId: String(row.categoria_id),
    subcategoryId:
      row.subcategoria_id !== null && row.subcategoria_id !== undefined
        ? String(row.subcategoria_id)
        : null,
    imageUrl: `/api/v1/garments/${id}/image`,
    mainColor: row.color_principal,
    secondaryColors: Array.isArray(row.colores_secundarios) ? row.colores_secundarios : [],
    pattern: row.estampado ?? null,
    material: row.material ?? null,
    seasons: Array.isArray(row.temporadas) ? row.temporadas : [],
    associatedStyles: Array.isArray(row.estilos_asociados) ? row.estilos_asociados : [],
    status: row.estado,
    createdAt: toIsoUtc(row.fecha_registro),
  };

  if (includeAiAttributes) {
    dto.aiAttributes = row.atributos_ia ?? null;
  }

  return dto;
}

module.exports = {
  toIsoUtc,
  toCategoryDto,
  toSubcategoryDto,
  toTempUploadDto,
  toGarmentDto,
};
