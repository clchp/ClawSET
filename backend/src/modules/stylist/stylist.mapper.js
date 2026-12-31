'use strict';

function toIsoUtc(value) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toStylistRequestDto(row) {
  const dto = {
    id: String(row.id),
    occasion: row.ocasion,
    desiredStyle: row.estilo_deseado ?? null,
    weather: row.clima && typeof row.clima === 'object' ? row.clima : {},
    additionalPreferences:
      row.preferencias_adicionales && typeof row.preferencias_adicionales === 'object'
        ? row.preferencias_adicionales
        : {},
    includeExternalSuggestions: Boolean(row.incluir_sugerencias_externas),
    status: row.estado,
    requestedAt: toIsoUtc(row.fecha_solicitud),
  };

  if (row.outfits_count !== undefined && row.outfits_count !== null) {
    dto.outfitsCount = Number(row.outfits_count);
  }

  return dto;
}

module.exports = {
  toStylistRequestDto,
};
