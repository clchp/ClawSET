'use strict';

const AppError = require('../../shared/errors/AppError');
const { hashPassword, verifyPassword, verifyDummyPassword } = require('./users.password');

function normalizeEmail(rawEmail) {
  return rawEmail.trim().toLowerCase();
}

function toUserDto(row) {
  const questionnaireStatus = row.cuestionario_estado || 'pending';
  return {
    id: String(row.id),
    name: row.nombre,
    lastName: row.apellido,
    email: row.correo,
    status: row.estado,
    onboardingCompleted: questionnaireStatus === 'completed',
    questionnaireStatus,
  };
}

function createUsersService(usersRepository) {
  return {
    async register({ name, lastName, email, password }) {
      const normalizedEmail = normalizeEmail(email);

      const existing = await usersRepository.findByNormalizedEmail(normalizedEmail);
      if (existing) {
        throw AppError.emailAlreadyExists();
      }

      const passwordHash = await hashPassword(password);

      try {
        const created = await usersRepository.createUserWithProfile({
          name,
          lastName,
          email: normalizedEmail,
          passwordHash,
        });
        return toUserDto(created);
      } catch (err) {
        if (err && err.code === '23505' && err.constraint === 'uq_usuarios_correo_lower') {
          throw AppError.emailAlreadyExists();
        }
        throw err;
      }
    },

    async login({ email, password }) {
      const normalizedEmail = normalizeEmail(email);
      const user = await usersRepository.findByNormalizedEmail(normalizedEmail);

      if (!user) {
        await verifyDummyPassword(password);
        throw AppError.invalidCredentials();
      }

      const passwordMatches = await verifyPassword(user.password_hash, password);
      if (!passwordMatches || user.estado !== 'active') {
        throw AppError.invalidCredentials();
      }

      return toUserDto(user);
    },

    async getMe(userId) {
      const user = await usersRepository.findPublicById(userId);
      if (!user || user.estado !== 'active') {
        throw AppError.unauthenticated();
      }

      return toUserDto(user);
    },

    async updateMe(userId, { name, lastName }) {
      const updated = await usersRepository.updateBasicInfo(userId, { name, lastName });
      if (!updated) {
        throw AppError.unauthenticated();
      }

      return toUserDto(updated);
    },

    async deactivateMe(userId, { currentPassword }) {
      const user = await usersRepository.findByIdWithPassword(userId);
      if (!user || user.estado !== 'active') {
        throw AppError.unauthenticated();
      }

      const passwordMatches = await verifyPassword(user.password_hash, currentPassword);
      if (!passwordMatches) {
        throw AppError.invalidCredentials('La contraseña actual es incorrecta.');
      }

      const result = await usersRepository.deactivateAccountAndRevokeSessions(userId);
      if (!result.deactivated) {
        throw AppError.unauthenticated();
      }

      return result;
    },
  };
}

module.exports = {
  createUsersService,
  normalizeEmail,
  toUserDto,
};
