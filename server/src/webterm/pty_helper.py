# Runs a shell on a pseudo-terminal for Clauto's in-app terminal (server/src/webterm/session.ts).
# Node has no pty of its own, and a native module would have to be compiled on every install, so this
# small relay, using only Python's standard library, does it instead. Linux and macOS.
#
#   python3 -I pty_helper.py COLS ROWS PROGRAM [ARGS...]
#
# fd 0: keystrokes for the shell     fd 1: what the shell prints
# fd 3: control lines, "R COLS ROWS" resizes the terminal
# Closing fd 0 hangs the shell up. The helper exits with the shell's exit code.
import errno
import fcntl
import os
import select
import signal
import struct
import sys
import termios

CHUNK = 65536
# Stop reading the shell while this much output is still waiting for Node, so a flood can't eat memory.
OUT_HIGH = 1 << 20


def set_size(fd, cols, rows):
    cols = max(2, min(cols, 1000))
    rows = max(1, min(rows, 500))
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))


def nonblocking(fd):
    fcntl.fcntl(fd, fcntl.F_SETFL, fcntl.fcntl(fd, fcntl.F_GETFL) | os.O_NONBLOCK)


def spawn(argv, cols, rows):
    master, slave = os.openpty()
    # The size is set before the shell starts, so its first prompt is already drawn for the right width.
    set_size(slave, cols, rows)
    pid = os.fork()
    if pid == 0:
        try:
            os.close(master)
            os.setsid()
            fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
            for fd in (0, 1, 2):
                os.dup2(slave, fd)
            if slave > 2:
                os.close(slave)
            os.closerange(3, 256)
            signal.signal(signal.SIGPIPE, signal.SIG_DFL)
            os.execvp(argv[0], argv)
        except BaseException as e:  # noqa: BLE001 - anything here must end the child, never return into the relay
            os.write(2, ('clauto: could not start %s: %s\r\n' % (argv[0], e)).encode())
        os._exit(127)
    os.close(slave)
    return pid, master


def exit_code(status):
    if os.WIFEXITED(status):
        return os.WEXITSTATUS(status)
    if os.WIFSIGNALED(status):
        return 128 + os.WTERMSIG(status)
    return 1


def main():
    cols, rows, argv = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3:]
    pid, master = spawn(argv, cols, rows)

    def hang_up(*_):
        try:
            os.killpg(pid, signal.SIGHUP)
        except OSError:
            pass

    signal.signal(signal.SIGTERM, lambda *_: (hang_up(), os._exit(129)))
    signal.signal(signal.SIGHUP, lambda *_: (hang_up(), os._exit(129)))
    signal.signal(signal.SIGPIPE, signal.SIG_IGN)

    for fd in (0, 1, master):
        nonblocking(fd)
    ctl_open, in_open, master_open = True, True, True
    to_shell, to_node, ctl_buf = b'', b'', b''
    status = None

    while True:
        readers = []
        if in_open and len(to_shell) < OUT_HIGH:
            readers.append(0)
        if ctl_open:
            readers.append(3)
        if master_open and len(to_node) < OUT_HIGH:
            readers.append(master)
        writers = []
        if to_shell and master_open:
            writers.append(master)
        if to_node:
            writers.append(1)
        if not master_open and not to_node:
            break
        try:
            r, w, _ = select.select(readers, writers, [], 0.5)
        except InterruptedError:
            continue

        if master in r:
            try:
                data = os.read(master, CHUNK)
            except OSError as e:
                # EIO: every program on the terminal has closed it (the shell exited).
                if e.errno not in (errno.EAGAIN, errno.EINTR):
                    data = b''
                else:
                    data = None
            if data == b'':
                master_open = False
            elif data:
                to_node += data
        if 0 in r:
            try:
                data = os.read(0, CHUNK)
            except OSError as e:
                data = None if e.errno in (errno.EAGAIN, errno.EINTR) else b''
            if data == b'':
                # Clauto closed the session: hang the shell up as closing a terminal window would.
                in_open = False
                hang_up()
            elif data:
                to_shell += data
        if 3 in r:
            try:
                data = os.read(3, 4096)
            except OSError as e:
                data = None if e.errno in (errno.EAGAIN, errno.EINTR) else b''
            if data == b'':
                ctl_open = False
            elif data:
                ctl_buf += data
                while b'\n' in ctl_buf:
                    line, ctl_buf = ctl_buf.split(b'\n', 1)
                    parts = line.split()
                    if len(parts) == 3 and parts[0] == b'R' and parts[1].isdigit() and parts[2].isdigit():
                        # The kernel sends SIGWINCH to the program in the foreground.
                        set_size(master, int(parts[1]), int(parts[2]))
                ctl_buf = ctl_buf[-4096:]
        if master in w and to_shell:
            try:
                n = os.write(master, to_shell)
                to_shell = to_shell[n:]
            except OSError as e:
                if e.errno not in (errno.EAGAIN, errno.EINTR):
                    to_shell = b''
        if 1 in w and to_node:
            try:
                n = os.write(1, to_node)
                to_node = to_node[n:]
            except OSError as e:
                if e.errno not in (errno.EAGAIN, errno.EINTR):
                    # Node is gone: nobody is left to show anything to.
                    hang_up()
                    os._exit(129)

        # A shell can exit while a background job keeps the terminal open; don't wait for that job.
        if status is None:
            done, st = os.waitpid(pid, os.WNOHANG)
            if done:
                status = st
                # Pick up what the shell printed last before it left (bounded: a background job may still be writing).
                try:
                    while len(to_node) < 4 * OUT_HIGH:
                        data = os.read(master, CHUNK)
                        if not data:
                            break
                        to_node += data
                except OSError:
                    pass
                master_open = False

    try:
        os.close(master)
    except OSError:
        pass
    if status is None:
        try:
            _, status = os.waitpid(pid, 0)
        except ChildProcessError:
            status = 0
    sys.exit(exit_code(status))


if __name__ == '__main__':
    main()
