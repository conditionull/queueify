const positionCommand = require('../services/positionCommand');

module.exports = positionCommand({
    name: 'topright',
    aliases: ['tr'],
    messages: {
        onlyMods: 'widget.topOnlyMods',
        saved: 'widget.topSaved',
        permission: 'widget.topPermission',
        missing: 'widget.topMissing'
    }
});
