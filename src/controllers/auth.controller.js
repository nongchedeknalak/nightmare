const authService = require('@services/auth.service');
const playerDataService = require('@services/player-data.service');
const Player = require('@models/player.model');
const { sendError } = require('@utils/response.util');

// Keep whitelist approval enforcement enabled by default.
// Setting WHITELIST_REQUIRE_APPROVAL=false allows registered pending accounts,
// but Steam verification, session validation, and ban checks remain active.
const REQUIRE_WHITELIST_APPROVAL =
  String(process.env.WHITELIST_REQUIRE_APPROVAL ?? 'true').trim().toLowerCase() !== 'false';

class AuthController {
  async authenticate(req, res) {
    try {
      const { authType, ticket, clientversion } = req.body;

      console.log(`Auth request - Type: ${authType}, Version: ${clientversion}`);

      if (authType !== 'steam') {
        return sendError(res, 400, 'Only Steam authentication is supported');
      }

      const verification = await authService.verifySteamTicket(ticket);

      if (!verification.success) {
        return sendError(res, 401, verification.error || 'Authentication failed');
      }

      const steamId = verification.steamId;
      const whitelistPlayer = await Player.findOne({ steamId });

      if (!whitelistPlayer) {
        return sendError(res, 403, 'Steam account is not registered');
      }
      if (whitelistPlayer.status === 'banned') {
        return sendError(res, 403, 'Your account has been banned');
      }
      if (REQUIRE_WHITELIST_APPROVAL && whitelistPlayer.status !== 'approved') {
        return sendError(res, 403, 'Your whitelist is not approved');
      }
      const steamName = await authService.getSteamPlayerName(steamId);
      const player = await playerDataService.getOrCreatePlayerData(steamId, steamName);
      const banCheck = playerDataService.checkBanStatus(player);

      if (banCheck.banned) {
        return sendError(res, 403, banCheck.reason);
      }

      const sessionToken = authService.generateJWT(steamId);
      await playerDataService.updatePlayerSession(player, steamId, sessionToken);

      console.log(`Auth successful for ${steamName} (${steamId})`);
      return res.status(200).json(
        await playerDataService.prepareAuthResponse(steamId, steamName, sessionToken)
      );
    } catch (error) {
      console.error('Auth endpoint error:', error);
      return sendError(res, 500, 'Internal server error');
    }
  }

  async verifySession(req, res, next) {
    try {
      const token = authService.extractToken(req);

      if (!token) {
        return sendError(res, 401, 'No token provided');
      }

      const player = await authService.verifyToken(token);

      if (!player) {
        return sendError(res, 401, 'Invalid token');
      }

      if (player.status === 'banned') {
        return sendError(res, 403, 'Your account has been banned');
      }
      if (REQUIRE_WHITELIST_APPROVAL && player.status !== 'approved') {
        return sendError(res, 403, 'Your whitelist is not approved');
      }

      const banCheck = playerDataService.checkBanStatus(player);

      if (banCheck.banned) {
        return sendError(res, 403, banCheck.reason);
      }

      req.player = player;
      return next();
    } catch (error) {
      if (error.name === 'TokenExpiredError') {
        return sendError(res, 401, 'Token expired');
      }

      console.error('Token verification error:', error);
      return sendError(res, 401, 'Invalid token');
    }
  }
}

module.exports = new AuthController();
