// The control channel closes even if the managed supervisor cannot run its signal handlers.
// Leave in-flight work for the next worker to recover and promptly release local ports and locks.
const exit = () => process.exit(1);
process.once('disconnect', exit);
if (!process.connected) exit();
process.channel.unref();
