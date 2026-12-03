"""Run the desktop E2E on a private D-Bus with a controllable logind session."""

import os
import subprocess
import sys
import tempfile
from pathlib import Path

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib


LOGIN = "org.freedesktop.login1"
SESSION = LOGIN + ".Session"
SESSION_ID = "ait-e2e"
SESSION_PATH = "/org/freedesktop/login1/session/ait"
PROPERTIES = dbus.PROPERTIES_IFACE


class Manager(dbus.service.Object):
    @dbus.service.method(LOGIN + ".Manager", in_signature="s", out_signature="o")
    def GetSession(self, session_id):
        assert session_id == SESSION_ID
        return SESSION_PATH

    @dbus.service.method(LOGIN + ".Manager", in_signature="u", out_signature="o")
    def GetSessionByPID(self, _pid):
        return SESSION_PATH


class Session(dbus.service.Object):
    locked = False

    @dbus.service.method(PROPERTIES, in_signature="s", out_signature="a{sv}")
    def GetAll(self, interface):
        assert interface == SESSION
        return {"Active": True, "Type": "x11", "CanLock": True, "LockedHint": self.locked}

    @dbus.service.method(PROPERTIES, in_signature="ss", out_signature="v")
    def Get(self, interface, name):
        return self.GetAll(interface)[name]

    @dbus.service.signal(PROPERTIES, signature="sa{sv}as")
    def PropertiesChanged(self, interface, changes, invalidated):
        pass

    @dbus.service.signal(SESSION)
    def Lock(self):
        pass

    @dbus.service.signal(SESSION)
    def Unlock(self):
        pass

    @dbus.service.method("org.ait.TestSession", in_signature="b")
    def SetLocked(self, locked):
        self.locked = bool(locked)
        if self.locked:
            self.Lock()
        else:
            self.Unlock()
        self.PropertiesChanged(SESSION, {"LockedHint": self.locked}, [])

    @dbus.service.method("org.ait.TestSession", connection_keyword="bus")
    def RemoveLogind(self, bus=None):
        bus.release_name(LOGIN)


def run(command):
    DBusGMainLoop(set_as_default=True)
    with tempfile.TemporaryDirectory(prefix="ait-desktop-bus-") as temp:
        address = "unix:path=" + str(Path(temp, "bus"))
        config = Path(temp, "bus.conf")
        config.write_text(
            f"""<busconfig><type>session</type><listen>{address}</listen><auth>EXTERNAL</auth>
            <policy context="default"><allow user="{os.getuid()}"/><allow own="*"/>
            <allow send_destination="*"/><allow receive_sender="*"/></policy></busconfig>"""
        )
        with subprocess.Popen(
            ["dbus-daemon", "--config-file=" + str(config), "--nofork", "--print-address=1"],
            stdout=subprocess.PIPE,
            text=True,
        ) as daemon:
            try:
                if not daemon.stdout.readline().startswith(address):
                    raise RuntimeError("Private test bus did not start")
                bus = dbus.bus.BusConnection(address)
                name = dbus.service.BusName(LOGIN, bus, do_not_queue=True)
                # Keep the exported objects alive for the duration of the Electron run.
                _manager = Manager(name, "/org/freedesktop/login1")
                _session = Session(name, SESSION_PATH)
                env = dict(
                    os.environ,
                    DBUS_SYSTEM_BUS_ADDRESS=address,
                    DBUS_SESSION_BUS_ADDRESS=address,
                    AIT_TEST_DESKTOP_BUS=address,
                    XDG_SESSION_ID=SESSION_ID,
                    XDG_SESSION_TYPE="x11",
                    XDG_CURRENT_DESKTOP="",
                )
                for key in (
                    "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
                    "XDG_RUNTIME_DIR", "XDG_STATE_HOME",
                ):
                    directory = Path(temp, key)
                    directory.mkdir(mode=0o700)
                    env[key] = str(directory)
                env.pop("ELECTRON_RUN_AS_NODE", None)
                loop = GLib.MainLoop()
                with subprocess.Popen(command, env=env) as child:
                    def exited(_pid, status):
                        child.returncode = os.waitstatus_to_exitcode(status)
                        loop.quit()

                    GLib.child_watch_add(GLib.PRIORITY_DEFAULT, child.pid, exited)
                    try:
                        loop.run()
                    finally:
                        if child.returncode is None:
                            child.terminate()
                return child.returncode
            finally:
                daemon.terminate()


if __name__ == "__main__":
    display = os.environ.get("AIT_TEST_XVFB_DISPLAY")
    if not display or display != os.environ.get("DISPLAY"):
        sys.exit("Run inside the disposable Xvfb display specified by AIT_TEST_XVFB_DISPLAY")
    if not sys.argv[1:]:
        sys.exit("Pass the Electron command and its arguments")
    sys.exit(run(sys.argv[1:]))
