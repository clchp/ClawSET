'use strict';

function toIsoUtc(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toRatingReasonCatalogDto(row) {
  return {
    id: String(row.id),
    code: row.codigo,
    name: row.nombre,
    polarity: row.polaridad,
  };
}

function toOutfitRatingDto(ratingRow, reasonRows = []) {
  if (!ratingRow) return null;
  return {
    id: String(ratingRow.id),
    score: Number(ratingRow.puntuacion),
    liked: Boolean(ratingRow.le_gusta),
    comment: ratingRow.comentario ?? null,
    reasons: (reasonRows || []).map((r) => ({
      reasonId: String(r.motivo_id),
      code: r.motivo_codigo,
      name: r.motivo_nombre,
      polarity: r.motivo_polaridad,
      outfitElementId:
        r.outfit_elemento_id !== null && r.outfit_elemento_id !== undefined
          ? String(r.outfit_elemento_id)
          : null,
    })),
    ratedAt: toIsoUtc(ratingRow.fecha_valoracion),
    updatedAt: toIsoUtc(ratingRow.fecha_actualizacion),
  };
}

function toOutfitElementDto(row) {
  const base = {
    id: String(row.id),
    type: row.tipo_elemento,
    role: row.rol,
    position: Number(row.posicion),
  };

  if (row.tipo_elemento === 'wardrobe_garment') {
    const garmentId = String(row.prenda_id);
    base.garment = {
      id: garmentId,
      name: row.prenda_nombre ?? 'Prenda',
      categoryId:
        row.prenda_categoria_id !== null && row.prenda_categoria_id !== undefined
          ? String(row.prenda_categoria_id)
          : null,
      categoryName: row.prenda_categoria_nombre ?? null,
      mainColor: row.prenda_color_principal ?? null,
      status: row.prenda_estado ?? 'unavailable',
      isDeleted:
        row.prenda_fecha_eliminacion !== null && row.prenda_fecha_eliminacion !== undefined,
      imageUrl: `/api/v1/garments/${garmentId}/image`,
    };
  } else if (row.tipo_elemento === 'external_suggestion') {
    const rawSnapshot =
      row.datos_snapshot && typeof row.datos_snapshot === 'object' ? row.datos_snapshot : {};
    // Omitir cualquier clave interna o URL externa de imagen (cero hotlinking / cero exposición de storageKey)
    const {
      storageKey: _ignoredStorageKey,
      imagePermission: _ignoredImagePermission,
      imageUrl: _ignoredExternalImageUrl,
      ...safeSnapshot
    } = rawSnapshot;

    base.productSnapshot = {
      ...safeSnapshot,
      store: safeSnapshot.store ?? row.tienda_nombre ?? null,
      originalUrl: safeSnapshot.originalUrl ?? row.url_producto ?? null,
      imageUrl: row.archivo_snapshot_id
        ? `/api/v1/outfit-elements/${String(row.id)}/image`
        : null,
      availabilityCheckedAt:
        safeSnapshot.availabilityCheckedAt ?? toIsoUtc(row.fecha_verificacion),
    };
    base.availability = row.estado_disponibilidad ?? 'unknown';
  }

  return base;
}

function toOutfitSummaryDto(outfitRow, elementRows = []) {
  return {
    id: String(outfitRow.id),
    rootOutfitId: String(outfitRow.outfit_raiz_id),
    parentOutfitId:
      outfitRow.outfit_padre_id !== null && outfitRow.outfit_padre_id !== undefined
        ? String(outfitRow.outfit_padre_id)
        : null,
    versionNumber: Number(outfitRow.numero_version),
    isCurrentVersion: Boolean(outfitRow.es_version_vigente),
    versionsCount:
      outfitRow.versions_count !== null && outfitRow.versions_count !== undefined
        ? Number(outfitRow.versions_count)
        : 1,
    origin: outfitRow.origen,
    name: outfitRow.nombre,
    occasion: outfitRow.solicitud_ocasion ?? null,
    explanation: outfitRow.explicacion ?? null,
    compatibilityScore:
      outfitRow.puntuacion_compatibilidad !== null &&
      outfitRow.puntuacion_compatibilidad !== undefined
        ? Number(outfitRow.puntuacion_compatibilidad)
        : null,
    isFavorite: Boolean(outfitRow.es_favorito),
    generatedAt: toIsoUtc(outfitRow.fecha_generacion),
    elements: elementRows.map(toOutfitElementDto),
  };
}

function toOutfitDetailDto(outfitRow, elementRows = [], ratingDto = null) {
  return {
    id: String(outfitRow.id),
    rootOutfitId: String(outfitRow.outfit_raiz_id),
    parentOutfitId:
      outfitRow.outfit_padre_id !== null && outfitRow.outfit_padre_id !== undefined
        ? String(outfitRow.outfit_padre_id)
        : null,
    versionNumber: Number(outfitRow.numero_version),
    isCurrentVersion: Boolean(outfitRow.es_version_vigente),
    versionsCount:
      outfitRow.versions_count !== null && outfitRow.versions_count !== undefined
        ? Number(outfitRow.versions_count)
        : 1,
    origin: outfitRow.origen,
    name: outfitRow.nombre,
    occasion: outfitRow.solicitud_ocasion ?? null,
    explanation: outfitRow.explicacion ?? null,
    compatibilityScore:
      outfitRow.puntuacion_compatibilidad !== null &&
      outfitRow.puntuacion_compatibilidad !== undefined
        ? Number(outfitRow.puntuacion_compatibilidad)
        : null,
    isFavorite: Boolean(outfitRow.es_favorito),
    generatedAt: toIsoUtc(outfitRow.fecha_generacion),
    currentRating: ratingDto ?? null,
    elements: elementRows.map(toOutfitElementDto),
  };
}

module.exports = {
  toRatingReasonCatalogDto,
  toOutfitRatingDto,
  toOutfitElementDto,
  toOutfitSummaryDto,
  toOutfitDetailDto,
};
