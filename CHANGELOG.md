# Changelog

What has changed in queueify. The dashboard shows the same list under **What's new**, at
<http://127.0.0.1:3002/#changelog>.

Newest version at the top.

## 45.5.0

### Added

- **Make your own commands like `!tr` and `!bc`.** In the theme editor, open **OBS** and type a name under
  **Place in OBS**. There's no limit on how many
  - `!cam set` saves the spot, and `!cam` moves the widget there
  - Every theme has its own spot for each command
  - Give them more names or a wait in **Admin panel → Commands**

### Fixed

- **Fixed a blurry widget after making it bigger in OBS.** It only stayed sharp in the scene you picked
  during setup. It now works in every scene the widget is in
- **Fixed the widget being drawn too small when stretched past four times its size**

## 45.4.0

### Added

- **Four pop-out themes, where part of the design sticks out past the card.** In the theme editor,
  click the theme's name, open **Premade**, and search "popout"
  - They are Peek, Sticker, Encore, and Lollipop
  - Peek can take its colors from the album art, and can show a progress bar
- **Pixel Quest shows who requested the song.** To leave it out, turn off **Show who requested it** when
  you pick the theme
- **A Written by hand song change.** The title and artist are written on when the song changes. Pick it
  under **Motion**, then **Song change**. Snapshot and Grimoire use it
- **Drawings to add to your theme**, such as flowers, a sheep, and a spellbook. Press **Add a widget**, then
  **Add** on **Icon**, and search for one
- **Two fonts for old books**: IM Fell English and Cormorant Garamond

### Changed

- **Redrew Grimoire and Blocky.** Themes you already made from them stay as they are
  - Grimoire is an open spellbook in a patch of flowers
  - Blocky is a piece of a block world, with a sheep on it

### Removed

- **The Broadcast and Arcade premades.** Themes you already made from them stay as they are

### Fixed

- **Fixed choppy icon animations.** To fix a theme you already made, open
  it in the theme editor and save it
- **A short artist name no longer scrolls when the progress bar starts to its left**

## 45.3.0

### Added

- **A Quit queueify button.** It's at the bottom left of the dashboard, the Admin panel, and Stats. You
  can also press **q**, then **Enter**, in the queueify window

### Fixed

- **Ctrl+C works after switching from git to the desktop version.** It did nothing until you opened
  queueify again
- **Closing the queueify window saves your last change first**

## 45.2.0

### Added

- **A new color picker in the theme editor.** It looks the same in every browser
  - Every color can be see-through. Use the second slider, or type a percentage
  - The colors in your theme, on the cover, and used lately are one click away
  - Click the left half of the color preview to go back to the color it was
  - Drag it by its top bar to move it. Double-click the bar to put it back
- **Add another icon, card, or label from the Parts list.** Press **Add** beside its heading
- **Animated icons.** In the theme editor, open **Parts → Add a widget** and press **Add** on
  **Icon**. The ones that move are at the top
  - There are volume bars, an equalizer, a speaker, a spinning record, a heartbeat, and more
  - Any other icon can move too. Click it and pick a **Motion**: pulse, spin, bounce, sway, or float
  - **Motion speed** makes it faster or slower
  - Icons stop moving when the song is paused
- **The waveform progress bar can move.** Click the bar, set **Shape** to **A waveform**, and pick a
  **Motion**: dance or ripple
  - **Motion speed** makes it faster or slower
  - It stops moving when the song is paused
- **The progress bar can be just for looks.** Click the bar and turn on **Just for looks**. All of it is
  filled, and it stops showing how far the song is
- **Tips for the part you click.** Click anything on your widget, then open **Tips** under the preview
- **New Help answers for all of this.** Ask in **Help**
- **Git users can move to the desktop version in one click, on Windows.** It's optional. In the
  dashboard, press **Switch to desktop**, or **Stay on git** to hide it
  - It installs the desktop version and brings your logins, settings, themes, and stats along
  - If the desktop version already has data, you choose which to keep. The other is set aside
  - Your git folder stays as it is. If anything goes wrong, it starts again from there

### Fixed

- **Closing queueify waits for your last change to be saved.** On a busy computer it could be lost

## 45.1.0

### Added

- **The bot can stay quiet in chat.** Turn off **Admin panel → Settings → Bot replies in chat**
  - Requests and commands still work, without any reply
  - Mods still get answers to their own commands
- **Switch off single chat messages.** In **Admin panel → Chat messages**, use the switch next to a
  message, and the bot never says it
- **Show how many requests are waiting on the widget.** In the theme editor, open
  **Parts → Add a widget** and press **Add** on **Requests waiting**
  - Choose how the number changes: roll, slide, flip, pop, fade, or none
  - The number can have its own font and color
  - It can hide when nobody is waiting
- **Long queues wait their turn.** Once 50 requests are in Spotify, queueify keeps the rest in order
  and adds them as songs play
  - `!q` and the widget still count all of them, and they survive a restart
  - They don't show in the Spotify app until it's their turn, and only move while queueify is open
- **`!queueifyabout` tells chat what queueify is.** It links to the website and the download page
  - Add a shorter name or change how often it can run in **Admin panel → Commands**
  - Change what it says in **Admin panel → Chat messages**
- **`!qclear` clears the requests waiting their turn.** Channel point redeems get their points back
  - Songs already in Spotify stay there
- **Add widgets to a theme from Parts.** Open **Parts → Add a widget** for who requested the song, how
  many are waiting, what's up next, your own text, icons, and cards
  - Each picture is your own theme with that widget on it. Point at one to see it on the preview
  - Text, icons, and **Up next** start in your title's color, so you can read them on light themes
  - What you add shows up under **On your theme**
- **Ask the theme editor a question.** Open **Help** and type it in your own words
  - **Show me** opens the setting it's about
- **Try a theme on other songs in the editor.** Pick a long title, a bright cover, or a dark cover
  under the preview
- **Tips and shortcuts under the preview in the editor.** The arrow on the right folds them away

### Changed

- **The theme editor has a new layout.** Every setting is still there, sorted by the icons on the
  right: Parts, Words, Colors, Shape, Motion, Rewards, OBS, and Help
  - Less used settings are folded under **Border** and **Effects**. Click one to open it
  - Point at a **?** to see what a setting does
- **Pick a theme by its picture.** Click the theme's name at the top of the editor
  - Rename, duplicate, export, or delete a theme from its **⋯** menu
  - **Premade**, **Import**, and **New theme** are there too
- **The editor asks for a theme's name when you first save it**
- **Island: bloom has a new animation**
- **The Island song changes are gentler on big widgets**
- **Chat no longer shows in the queueify window.** The window only shows what queueify does
  - To see chat there again, turn on **Admin panel → Settings → Show chat in the queueify window**
- **The bot's replies are paced to stay inside Twitch's chat limits.** When many requests come in
  at once, their replies go out together in one message, and everyone is still tagged
- **The setup pages, Admin panel, and Stats have a new look, in dark and light**
- **The dashboard tells you when the bot isn't a mod.** A bot that isn't a mod or VIP can be
  blocked by Twitch for an hour if it replies too often
  - Type `/mod` and the bot's name in your Twitch chat to fix it
- **Stats and recaps open much faster on busy channels**
- **Your request history is now one file for each year.** queueify sorts it the first time it starts
  - Your old `queue-history.jsonl` stays in the `data` folder
- **All time on the Stats page shows a loading bar while it reads every year**
- **A year's recap only counts that year.** Tickets, first songs, and who brought an artist first
  all start fresh each year

### Removed

- **The Spiffy premade theme.** Themes you already made from it are not changed

### Fixed

- **The Island song changes no longer skip as they close**
- **Island: slide now works on tall widgets**
- **The widget no longer blinks when you try a milestone and then another effect**
- **queueify no longer stops if it replies while Twitch chat is reconnecting**
- **queueify no longer freezes while it makes the year's recap links**
- **A long request history no longer slows queueify down during streams.** A very long one no
  longer shows up as empty in stats, recaps, and perks
- **A song far back in a long queue can't be requested again** while **Turn away songs already in
  the queue** is on
- **A dropped connection no longer puts a request in Spotify twice**
- **Songs that played no longer show up in stats without their artist** when Spotify can't be
  reached
- **When Spotify is too busy to answer, viewers are told so.** Channel point redeems get their
  points back. Before, the request could wait for a long time

## 45.0.0

### New

- **Download queueify for Windows, macOS, or Linux.** No git, Node, or terminal needed
  - Get it from <https://queueify-docs.vercel.app/download>
  - Windows has an installer, with a Start menu shortcut
- **Update with one click.** When a new version is out, the dashboard shows **Update now**
  - If the new version can't start, the one you had comes back
  - A copy of your data from before each update is kept in the `backups` folder

### Changed

- **Your files now live in one `data` folder.** That's `.env`, your logins, settings, aliases,
  chat messages, and the themes you made
  - They're moved there the first time you start queueify. Nothing else is needed
  - To move to a new computer, copy the `data` folder

### Fixed

- **The terminal no longer fills with EventSub messages after first-time setup.** Channel point
  redemptions work straight away, without a restart

## 44.9.0

### New

- **Limit how many songs each viewer can have in the queue at a time.** It's off until you set it
  - Set it in **Admin panel → Settings → Queued songs per viewer**, or with `!songlimit 3`
  - `!songlimit off` turns it off
  - The streamer has no limit

### Changed

- **Admin panel → Settings:** the four limits have a ? that explains them
- **Admin panel → Settings:** the ? next to **Turn away songs already in the queue** explains what
  it does
- **Chat messages you reword are saved to `config/messages.local.json`.** Updating queueify no
  longer clashes with them
  - Wording you changed before is moved there when you start queueify
  - If `git status` still lists `config/messages.json` as changed after that, run
    `git restore config/messages.json` to clear it

### Fixed

- **`!redeemon` and `!redeemoff` reply in chat again.** They went quiet after chat messages were
  saved in the Admin panel
- **Viewers blocked with `!deny` are told they can't queue again**

## 44.8.0

### New

- **Press Enter in the terminal to show the widget and dashboard links again.** Type `o` and
  press Enter to open the dashboard
- **The terminal tab's title shows the dashboard link**

### Changed

- **New look for the Setup pages, the Admin panel, and the effect picker viewers open from
  `!fx`**
- **Admin panel → Settings:** Queue, Chat requests, Channel points, and Subs only are at the top.
  Click one to turn it on or off
- **Explanations in the Admin panel are behind a ?.** Hover or tap it to read one
- **Admin panel → Commands:** type a word and press Enter to add it to a command. Click its × to
  remove it
- **Admin panel → Chat messages:** messages are grouped and folded. Click a group to open it
  - Click a placeholder like `{{username}}` under a message to put it where the cursor is
  - **Reset** shows only on messages you've changed

## 44.7.0

### New

- **Dynamic Island premade theme**
  - As a viewer's song starts, it grows to show who requested it, then draws back up
  - Pick how it changes songs, and whether it shows the time or the requester, in the premade
    picker
- **Cyberpunk premade theme**
- **Premade themes can have options.** Pick them in the premade picker before using the theme
- **New song changes in the theme editor.** Pick them under **Song change**
  - **Glitch**
  - **Island: squeeze**, **bloom**, **bounce**, and **slide**
  - **Speed** makes any song change faster or slower
- **Cards can lean and have their corners cut off.** Use **Slant** and **Cut corners** on a card
- **The requester's name can show for a few seconds as their song starts.** Select **Requested
  by**, then set **When it shows** to **As their song starts**
- **The song length can count down.** Select it and tick **Count down** to show what's left, like
  `-2:15`
- **Recaps for every month and year, starting January 2027.** Open them from **Stats → Recaps**
  - Step through with a click or the arrow keys. **Play** steps through by itself, for showing it
    on stream
  - Click **Share** to save a slide as a picture. On a phone, choose **Save Image** to put it in
    Photos
  - A monthly recap shows the month's top songs and top artists
  - The yearly recap adds chat's top albums, its busiest hour, its request twins, the biggest
    crowd, and more
  - Click a cover to open its album on Spotify
  - A recap opens once its month or year is over
  - When one opens, queueify tells you in chat, in the terminal, and with a banner on the
    dashboard
    - Type `yes` in chat, click **Dismiss**, or open the recap to stop the reminders
    - Reword the chat lines under **Admin panel → Chat messages → Recaps**
  - Open anyone from the **Stats** page for their own recap
  - Viewers get their yearly recap on their phone: they type `!recap` in chat for their own link
    - The links go up the first time queueify runs after the year is over, and last 14 days
    - Every recap stays on your Stats page after that
    - Turn them off under **Admin panel → Queue → Share viewer recaps as links**
  - Thanks to [@olticul](https://github.com/Olticul) for testing the recaps
- **Back up your stats.** Click **Back up your stats** on the Stats page to save a copy of your
  request log
- **Chat can be told roughly when a song will play.** "plays in about 9 min" is added to the
  message when a song is queued
  - Turn it on under **Admin panel → Settings → Say when a queued song will play**

### Changed

- **A milestone fills a theme's panel, not the room around it**
- **Use on stream works on a theme you haven't saved**
- **`!q` says how many more songs there are past the first 10.** "...and 4 more after these"
  - Change the wording in **Admin panel → Chat messages**
- **The Stats page is new.** Pick the last stream, this month, this year, or all time
  - Pick anyone who requested to see their songs and artists
  - Each reason a request was turned away links to the setting behind it

### Fixed

- **The "Reconnect Twitch" warning goes away as soon as you reconnect.** Before, it stayed until
  queueify restarted
- **A Twitch login that stops working is renewed** without a restart
- **Updating no longer fails after `!qoff` or picking a theme.** Before, `git pull` could refuse
  to update

## 44.6.0

### New

- **Detached Wide premade theme.** Detached on its side, for the top or bottom of a scene
- **Showing who requested a song is easier in the theme editor.** It has its own **Requested by**
  row, under **Up next**
  - Click **Add** and the line appears under the artist, in the artist's font and color
  - Change the words around the name in **Before the name** and **After the name**

### Removed

- **Orbit and Orbit Wide premade themes.** Themes you already made from them still work

## 44.5.0

### New

- **Subs-only song requests.** While it's on, only subs can queue songs
  - Turn it on under **Admin Panel → Settings → Subs only**, or type `!subonly on` and `!subonly off`
  - Non-subs are turned away, and channel points are refunded
  - Mods need to be subbed too. You can always queue songs yourself
  - A viewer the bot can't confirm as a sub is asked to say something in chat, then try again
  - "[SUBS ONLY]" is added to the end of your reward's description while it's on, and removed
    when it's off. Change the wording under **Admin Panel → Settings → Reward note while subs only**
- **Chat is told when a viewer's song starts.** The bot says the song and who queued it
  - It's on by default. Switch it off under **Admin Panel → Settings → Announce requests as they
    play**
  - Change the wording in **Admin Panel → Chat messages**

### Changed

- **Aliases you set on the dashboard are saved in `config/aliases.local.json`.** Updating queueify
  never clashes with them
  - Aliases you already set keep working

### Fixed

- **Songs are no longer turned away when Spotify changes songs during the queue check.** Viewers
  were told "Couldn't check the Spotify queue" and their song wasn't added

## 44.4.1

### Fixed

- **Empty command crashed bot.** Single character command was shifted then .toLowerCase() was applied to nothing. This is now resolved. Thanks to [@meislucas](https://github.com/meislucas) for finding it!

## 44.4.0

### Fixed

- **Blocked users can't queue songs.** Viewers on the blocked users list are turned away with a chat
  message, and channel points are refunded. Thanks to [@meislucas](https://github.com/meislucas)
- **`Command !deny @user` @ symbol stripped.** The `@` is stripped, so the name matches the viewer when they try to queue
  
### Changed

- **The `otpauth` package is pinned to version 9.5.2.** It was set to "latest", so a future release
  could have broken the bot. Thanks to [@meislucas](https://github.com/meislucas)
- **Updated dependencies**, including `axios`, `body-parser` and `qs`

## 44.3.0

### New

- **The fx reminder message requirement.** The scheduled reminder no longer sends if the queue is disabled or the chat & reward requests 
  are disabled

## 44.2.0

### New

- **Songs already in your queue are turned away.** If a viewer asks for a song that's already in
  your Spotify queue, the bot says so instead of adding a second copy
  - Channel points are refunded
  - It's on by default. Switch it off under **Admin Panel → Settings → Turn away songs already in
    the queue**
  - It checks the next 20 songs in your Spotify queue
  - Change the wording in **Admin Panel → Chat messages**

### Fixed

- **`!np` names who queued the song far more reliably.** Some requests used to show no name:
  - Requests made with a link from another country
  - Songs paused for a long time
  - Songs playing when the bot restarts
  - Requests behind more than 20 songs in your Spotify queue
  - Requests ahead of a song you removed from the queue
  - Several viewers requesting at the same moment
- **`!np` no longer names the wrong viewer**
  - A requested song you play yourself before its turn isn't credited to the viewer
  - If you remove a viewer's song and the same song plays straight away, they're still credited
- The widget's **Up next** row names requesters the same way
- **Tier 2 and Tier 3 subs get their tier's effects.** Some were treated as Tier 1
  - Reconnect Twitch on the dashboard to get the new permission scope

## 44.1.0

### New

- **Chat reminder for `!fx`.** The bot can tell chat every so often that subs can pick their own
  song effect. Turn it on under **Admin Panel → Viewer rewards → Chat reminder**
  - Pick how often, from 5 to 240 minutes
  - Write your own message. `{{url}}` becomes the link to the effect picker
  - Set how many chat messages there have to be since the last one before it posts again.
    The bot's own messages don't count
  - It's off until you turn it on

### Fixed

- **Open** next to **Picker page** in Viewer rewards now opens the same short link `!fx` gives
  viewers
- Removed two testing tools that were left in the theme editor by mistake: **Save over premade**
  and **Queue as viewer**

## 44.0.0

### New

- **Premade themes.** **Start from a layout** is now **Premade themes**, a list of finished themes.
  The one you pick plays your current song, at the size it will be in OBS. Pick one, change
  anything, and save it as your own
  - New ones: Frostbite, Pocket, Orbit, Orbit Wide, Pixel Quest, Arcade, Blocky, Vinyl, Snapshot,
    Broadcast, Aurora, Grimoire, and Detached
  - Minimal and Swag are the built-in themes of the same names, as a starting point
  - They're grouped by shape: Banner, Panel, and Portrait
  - Search by name, or by what a theme has in it, such as Pixel or Up next
  - Move through the list with the up and down arrow keys
  - Try each one on a dark, light, or clear backdrop
  - Open it from the button in the theme editor's top bar, or from under the canvas
- **Open the built-in themes in the theme editor.** default, minimal, and swag are at the bottom of
  the theme list, under **Built in (read-only)**
  - They open read-only, so you can look without changing anything
  - To make your own version, change it and save it under a new name
- **Song change animations.** Pick how the art and text change over to the next song: Slide,
  Fade, Flip, Pop, or Wipe, under **Song change** in the theme editor
  - A skip back to the song before runs the other way
  - The colors taken from the album art blend into the new song's
  - Watch one on the preview with **Previous** and **Next**
  - New themes start with Slide. Themes you already have don't change
- **Viewer rewards.** When a song a viewer requested starts, the widget celebrates them. It works
  as it comes. To change it, open **Admin Panel → Viewer rewards**
  - Regulars get an effect once they've requested enough songs: Sparkles from 10, Stars from 50,
    and Embers from 100
  - On a viewer's 10th, 25th, 50th, 100th, 250th, 500th, and 1000th song, the widget steps aside
    for a few seconds and celebrates them by name
  - Subs pick their own effect, and colors if they like. `!fx` links to a page that plays them
    all. Pick one and tap **Copy**, then paste the command, like `!fx glitch gold`, in chat
  - `!fx gold glitch` and `!fx Glitch!` work too
  - Until they pick, Tier 1 subs start with Sparkles, Tier 2 with Scatter, and Tier 3 with
    Lightning. Change any of them under **Subscribers**
  - Keep any effect for Tier 2 or Tier 3 subs under **What subs can pick**. The picker page marks
    those effects with the tier they need. Tier 3 subs get the biggest version of their effect
  - Effects and milestones have a switch each, in the admin panel and in every theme
  - 48 effects in five kinds:
    - Bursts that fill the whole widget
    - Effects that move the widget's own parts, like Scatter, Wave, Glitch, and Spotlight
    - Light shows around it, like Comet, Warp, and Aurora
    - Glow: soft light, like Bokeh, Fairy dust, Shine, and Lens flare
    - Magic: spells, like Rune, Portal, Slash, and Impact
  - Colors: the album's own, Rainbow, Gold, Silver, Ice, Fire, Candy, Neon, or Sunset
  - Try every effect on a sample widget in the admin panel, or over your theme in the editor
  - Milestones, which effects subs can pick, and how each effect looks are under **More
    settings**
  - New themes and the premades have rewards on. Themes you already have start with them off
  - To switch them on in all your themes at once, press **Turn on in every theme** in **Admin
    Panel → Viewer rewards**. Or tick **Reward effects** and **Milestones** in one theme's editor
- **Ambience.** A theme can have something drifting quietly across it while music plays:
  embers, snow, petals, bokeh, fireflies, dust motes, fog, or starlight. Pick one under
  **Ambience** in the theme editor
  - It fades out while a viewer's reward plays, and stops when the music does
  - It's off unless you pick one
- **Search the theme editor's settings.** The box at the top of the settings panel stays put as
  you scroll
  - Type a word like shadow or radius to see only those settings, and the parts with that name
  - Press <kbd>/</kbd> to jump to it, and <kbd>Esc</kbd> to clear it
- **Show all icons.** The icon picker has a button that lists every icon, or every match for what
  you typed, instead of the first 120
- **Up next.** A theme can show what plays next in your Spotify queue. Turn on **Up next** in the
  theme editor's parts list
  - It only appears while something is queued, and fades in and out on its own
  - Show album pictures, and who asked for each song
  - Set **Show** to **Only chat requests** to leave out the rest of your playlist
- **Labels.** Add your own text from the new **Labels** section, such as "Now playing"
  - Write `{requester}` and it becomes the viewer who requested the song. With no requester, the
    label fades out
- **Cards.** Add them from the new **Cards** section. A card is a shape you can put behind any part
  - Pick a color or gradient, and how see-through it is
  - Set its corners, border, and shadow. The border can be a gradient
  - Turn up **Bevel** to make it look like a button
  - Put it behind the album art, or over it as a label
  - Turn up **Frost** to blur the album art behind it
- **More progress bars**
  - A **squiggle**: the played part is a moving wave, and the rest is a plain line
  - A **gradient** fill
  - A **knob** that rides along the bar
- **More album art styles**
  - A border, or a gradient ring
  - **Pixelate**, for a blocky game look. It works on Canvas videos too
  - **Spin**, like a record. It stops when the music does
  - **Blur**. It works on Canvas videos too, and the edges and border stay sharp
- **Pixel fonts:** Press Start 2P, VT323, Silkscreen, and Pixelify Sans
- **Dot matrix fonts:** Doto and DotGothic16, under the new **Dot matrix** group
- **More fonts:** Geist, Geist Mono, Instrument Sans, Instrument Serif, DM Sans, DM Serif Display,
  Bricolage Grotesque, Unbounded, Syne, and Young Serif
- **Select several parts at once** in the theme editor. The toolbar over the canvas shows how
  - Drag a box across them from an empty spot, or from the space around the widget. Everything
    the box touches is selected
  - Hold <kbd>Ctrl</kbd> and click a part to add it, or to take it out. This works in the parts
    list too
  - Drag any selected part to move them all together, or nudge them with the arrow keys
  - Change the settings they have in common all at once, under **Change all of them**. Pick two
    icons to set both line weights, or a title and a label to give them one font
  - Where they're set differently, the setting says **Mixed**. The + and − buttons then move each
    one from its own value
- **Lock a part in place.** Click the padlock next to its eye in the theme editor's parts list
  - A locked part can't be dragged, resized, or nudged
  - Clicks go through it to whatever is underneath, so a card behind everything stays put while you
    work on top of it
  - The lock is saved with the theme
- **Select the canvas** by clicking an empty spot on it, or **Canvas** in the parts list
  - Drag its right or bottom edge to resize it
  - Lock the canvas to keep its size
- **Put any part over another.** Every part has a **Layer** row at the top of its settings
  - **Forward** and **Backward** move it past the next part it overlaps
  - **To front** and **To back** move it all the way
  - Under the buttons it says what the part is over and under
  - Or press <kbd>Ctrl</kbd>+<kbd>]</kbd> and <kbd>Ctrl</kbd>+<kbd>[</kbd>. Add <kbd>Shift</kbd> to go
    all the way
- **Parts can stick out past the panel.** Select the canvas and set **Panel inset**. The panel is
  drawn smaller than the canvas, and anything in the space around it hangs over its edge

### Fixed

- **The theme editor scrolls long titles and artists at the same speed as the widget.** It used to
  scroll them much faster
- **Canvas videos no longer restart every few seconds on stream**
- **Screen readers can name the icon-only buttons,** like the theme editor's padlock and eye, and
  the admin panel's switches
- **Ctrl+S saves in the theme editor,** as the Save button says. It used to open the browser's own
  save dialog

### Changed

- **Admin panel and Stats open straight from the dashboard's sidebar,** without a page in between
- **The Cards, Icons, and Labels headings in the parts list are easier to read,** and show how many
  you have
- **The minimal theme is new.** It's made in the theme editor now, the same as the Minimal premade
  - To make your own version, open it under **Built in (read-only)** and save it under a new name
- **The theme editor's toolbar says that holding <kbd>Ctrl</kbd> while dragging turns snapping off**
- **X, Y, Width, and Height are green in the theme editor,** so they're quicker to find
- **The waveform's Shuffle button is green**
- **A waveform has one Line roundness setting,** for the ends of its lines. The per-corner switch
  is gone from it, since it didn't change anything there
- **Hidden parts no longer show on the theme editor's canvas,** and can't be clicked or dragged
  there. Click one in the parts list to change it
- **Place in OBS and Behavior are always in the theme editor's settings panel,** even with nothing
  selected. You used to have to click a part first
- **The theme editor's preview keeps up with the stream.** The clock and progress bar move every
  second, and a new song shows up as soon as it does in OBS

## 43.5.0

### New

- **Icons can have a drop shadow.** Select an icon in the theme editor and turn up **Drop shadow**.
  You can set its angle, blur, and color. Suggested by [olticul](https://github.com/Olticul)
- **The font list shows which font you are using.** Your current font has a green outline, and the
  list opens scrolled to it. Suggested by [olticul](https://github.com/Olticul)

## 43.4.0

### New

- **queueify connects to OBS as soon as OBS opens.** If you started OBS after queueify, or
  restarted it mid-stream, scene themes and widget sizing used to stay off until someone typed
  `!tr` or `!bc`
- **A tidier theme-per-scene list.** The Widget themes page shows one row per OBS scene, with its
  theme on the right
  - The scene OBS is showing is marked **On screen**
  - **Unsaved changes** shows until you save
  - A row tells you if its theme has been deleted
  - **Reload scenes** keeps picks you have not saved
- **Assign to OBS scenes from the theme editor.** A new **Assign to OBS scenes** button takes you to
  the scene list on the dashboard

### Fixed

- **The OBS step on the dashboard no longer flickers between Configured and Not configured.** While
  OBS is closed, it shows **Saved - OBS is not open**
- **The dashboard connects to OBS when OBS has a password.** It used to say OBS was not open, even
  while `!tr` and `!bc` worked
- **No more confetti every time you open the dashboard**

## 43.3.0

### New

- **Block an account from using any command.** Add it to the **Command blocklist** on the Admin
  panel's Settings page. queueify ignores all of its commands, including song requests, even if it
  is a mod. Use this for bots that repeat chat, such as a translation bot copying `!skip`.
  Suggested by [olticul](https://github.com/Olticul)

### Fixed

- **Renaming a theme and changing its design no longer replaces the original.** Saving now asks
  whether to overwrite it or save it as a new theme. Suggested by [olticul](https://github.com/Olticul)
- **Border color None removes the border.** It used to leave a seam along one edge of a gradient.
  Suggested by [olticul](https://github.com/Olticul)
- **Icon color is easier to find.** Selecting an icon shows its color and style settings first.
  Suggested by [olticul](https://github.com/Olticul)
- **Saving with an icon selected no longer shows an error**
- **A theme with icons no longer shows Unsaved changes as soon as you click an icon**
- **Changing something and changing it back no longer leaves Unsaved changes.** This works in the
  theme editor and on all three Admin panel pages

## 43.2.0

### New

- **A fresh look for the dashboard.** It matches the
  [documentation site](https://queueify-docs.vercel.app/getting-started/introduction), with a
  sidebar on every page and a link to the docs. Switch between light and dark with the button in
  the header
- **Spiffy, a new layout to start from.** One slim row with the title, a waveform icon, the artist,
  and a progress bar, on a gradient from the album art. It replaces Ticker and Spotlight under
  **Start from a layout**. Themes you already made from those are not changed
- **A new default theme.** `!theme default` has a new design: album art on the left edge, the
  title in Righteous, song times on both sides of the progress bar, and a gradient from the album
  art. OBS resizes to fit it automatically
- **Classic is now called Default** under **Start from a layout**. It starts you from the new
  default theme. Themes you made from Classic are not changed

### Fixed

- **Title alignment works.** Centered and right-aligned titles used to stay on the left
- **Long centered or right-aligned lines no longer start cut off.** They start scrolling from their
  first word
- **The song times line up on songs over ten minutes**
- **Layout descriptions stay readable when you hover them** under **Start from a layout**

## 43.1.0

### New

- **Round each corner on its own.** Click the button beside **Corner radius** to set each corner
  separately, on the canvas, the album art, or the progress bar. Click it again to go back to one
  radius

## 43.0.0

### New

- **Blur and dim the canvas.** Two new sliders in **Canvas** soften and darken the widget's
  background and artwork, so the text stands out. Your gameplay is not affected
- **A drop shadow on any text.** Turn up **Drop shadow** on the title, artist, or song times. Once
  it is on, you can set its angle, blur, and color
- **Icons.** Over 2,000 icons from [Lucide](https://lucide.dev). Add one from the parts list and
  search by name, such as "heart" or "mic". You can move, resize, color, and rotate it, and it can
  take its color from the album art
- **A waveform progress bar.** Under **Progress bar → Shape**, draw the bar as a row of lines of
  different heights. **Shuffle** gives you a new pattern
- **Place the widget without typing in chat.** **Place in OBS** in the theme editor does what
  `!tr`, `!bc`, `!tr set`, and `!bc set` do
- **A tidier editor.** One toolbar replaces two rows of buttons, and the help is behind the **?**
  button

### Fixed

- **New theme starts a blank theme.** It used to open the layout picker. **Start from a layout** is
  under **⋯**
- **Dropdowns and fields are easier to read**
- **Text outlines are no longer clipped at the top and bottom**

## 42.0.0

### New

- **A Stats page**, at <http://127.0.0.1:3002/stats.html>. It counts from this version on, and
  your stats never leave your computer. It shows:
  - Songs queued, hours of music, unique artists, and unique requesters
  - Top requesters, most requested songs, and most requested artists
  - Why requests were turned away
  - Chat requests vs channel point redeems
  - Busiest hour of the day, and the decade mix
  - Each person's signature song
  - Listening twins, and the longest streak of streams in a row
  - Longest, shortest, oldest, newest, most obscure, and best known song
  - Artists requested exactly once
  - One row per stream
- **The Admin Panel's pages are tabs across the top**
- **`!np` says who queued the song.** It only names someone when queueify queued that song for
  them. Change the wording in **Admin Panel → Chat messages**
- **Every command can have a cooldown.** Set it in **Admin Panel → Commands**, for the whole chat,
  for each person, or both. Mods skip cooldowns. Only `!np` has one by default

### Fixed

- **Hold the - and + buttons to change a number quickly.** It speeds up the longer you hold
- **Dragging the playhead backwards no longer loses who queued the song,** or counts it as played
  twice

## 41.0.2

### Fixed

- **Spamming `!q` no longer queues the same song several times.** Chat requests and redeems now
  share one cooldown per person. By [meislucas](https://github.com/meislucas)
- **A channel without channel points no longer reconnects in a loop.** queueify takes chat
  requests only on those channels. By [meislucas](https://github.com/meislucas)

## 41.0.0

### New

- **Song times on the progress bar.** How far into the song you are on one side, and its length on
  the other. You can move, restyle, or hide them. Themes made before this have them turned off
- **An outline on any text.** Add an edge in any color around the title, artist, and song times. It
  keeps text readable over busy gameplay
- **A theme per OBS scene.** Give a scene a theme in **Widget themes** on the dashboard. queueify
  switches to it when OBS switches to that scene
- **Revert to last save.** One button in the theme editor throws away everything since you last
  saved. <kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes it
- **A warning when `!tr` or `!bc` need setting again.** After you change a theme's shape, the
  editor tells you which saved position to set again

### Fixed

- **Switching theme no longer flashes a half-drawn widget**
- **The theme editor plays the Canvas video.** The preview used to always show the album cover
- **Themes of a different shape are no longer squashed or cut off in OBS**
- **Saving a theme updates OBS straight away.** You no longer have to refresh the source
- **The editor's size warning is accurate.** It used to warn about designs that were fine
- **Make the OBS window this size now sticks.** It used to undo itself
- **Saved `!tr` and `!bc` positions survive a theme switch.** You no longer have to type the
  command again
- **Saved positions no longer stretch the widget.** Positions that were already stretched fix
  themselves
- **A widget you placed by hand stays where you put it.** It used to shrink a little on every theme
  switch
- **Switching theme puts the widget back where that theme was placed.** It used to creep away from
  the bottom or right edge
- **The widget is no longer slightly stretched after several theme switches**
- **The license is listed as MIT everywhere**

## 40.0.0

### New

- **Setup dashboard.** Connect Twitch, Spotify, and OBS, and create the channel point reward, all
  from one page at <http://127.0.0.1:3002>. It stays open while the bot runs
- **Admin Panel.** Change queue settings, rename commands, and edit every chat message without
  opening a file. Changes apply straight away
- **Visual theme editor.** Drag the album art, title, artist, and progress bar around a canvas,
  then save it as a theme you can switch to with `!theme`. It has 50 fonts, gradients, glow, and
  colors from the album art
- **Share themes.** Export a theme to a file, and anyone running queueify can import it as a new
  theme
- **Twitch login without a developer app.** Approve queueify on Twitch and you are done. Logins
  renew themselves
- **Spotify Canvas videos.** Paste your `sp_dc` cookie on the dashboard, and the widget plays
  Spotify's looping clips instead of the album cover. The dashboard shows how to find the cookie
- **Chat commands, listed.** The dashboard lists every command, what it does, who can use it, and
  its aliases

### Changed

- **Nothing needs a restart.** Changes to credentials, settings, aliases, chat messages, themes, and
  `.env` apply while the bot runs
- **The widget stays sharp on its own.** The 1x / 2x / 3x setting is gone, and the widget adjusts
  when you resize it in OBS
- **The widget reloads itself** when the bot starts and when the theme changes
- **Pick your OBS scene and source from a list** instead of typing their names
- **Setup problems are explained.** A command that cannot reach OBS says what is wrong and how to
  fix it

### Fixed

- Turning channel point requests off in the Admin Panel turns off the reward on Twitch. Viewers
  used to keep spending points
- Long titles and artists only scroll when they do not fit
- The queue no longer drifts out of step with what Spotify is playing
- Viewers get their channel points back when their song is refused
- queueify starts without a channel point reward, so channels that are not Affiliate or Partner can
  use chat requests

## Earlier

- queueify did not keep a changelog before 40.0.0
