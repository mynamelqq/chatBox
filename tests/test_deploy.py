import io
import sys
import unittest
import zipfile
from unittest.mock import Mock, call, patch

import deploy
import deploy_ubuntu as server


class DeploymentTests(unittest.TestCase):
    def test_runtime_archive(self):
        with zipfile.ZipFile(io.BytesIO(deploy.bundle())) as archive:
            self.assertIsNone(archive.testzip())
            names = set(archive.namelist())
            self.assertTrue({"__main__.py", "server.py", "image_search.py", "requirements.txt",
                             "web/index.html", "web/app.js", "web/dil/catalog.json"} <= names)
            self.assertEqual({name for name in names if not name.startswith("web/")},
                             {"__main__.py", "server.py", "image_search.py", "requirements.txt"})
            compile(archive.read("__main__.py"), "__main__.py", "exec")

    def test_check_never_connects(self):
        with patch.object(sys, "argv", ["deploy.py", "--check"]), patch("deploy.subprocess.run") as run:
            deploy.main()
            run.assert_not_called()

    def test_tunnel_binds_locally(self):
        with patch.object(sys, "argv", ["deploy.py", "ubuntu@host", "open", "-p", "2222"]), \
                patch("deploy.subprocess.Popen") as process, patch("deploy.socket") as network, \
                patch("deploy.webbrowser.open") as browser:
            tunnel = process.return_value.__enter__.return_value
            tunnel.poll.return_value = None
            tunnel.wait.return_value = 0
            with self.assertRaises(SystemExit):
                deploy.main()
            network.create_connection.assert_called_once()
            browser.assert_called_once_with("http://127.0.0.1:18000/")
            command = process.call_args.args[0]
            self.assertIn("127.0.0.1:18000:127.0.0.1:8000", command)
            self.assertIn("Port=2222", command)
            self.assertIn("--host 127.0.0.1", server.SERVICE)

    def test_activation(self):
        events = Mock()
        with patch.multiple(server, snapshot=events.copy, select_release=events.select,
                            systemctl=events.service, check_health=events.health):
            server.activate(None, "new")
            self.assertEqual(events.mock_calls, [call.copy(None, "new"), call.select("new"),
                             call.service("start"), call.health(), call.service("enable")])
            events.reset_mock()
            events.health.side_effect = [RuntimeError("failed"), None]
            with self.assertRaisesRegex(RuntimeError, "failed"):
                server.activate("old", "new")
            self.assertEqual(events.mock_calls, [
                call.service("stop"), call.copy("old", "new"), call.select("new"),
                call.service("start"), call.health(), call.service("stop"),
                call.select("old"), call.service("start"), call.health()])

    def test_failed_copy_restarts_old_service(self):
        events = Mock()
        events.copy.side_effect = OSError("disk full")
        with patch.multiple(server, snapshot=events.copy, select_release=events.select,
                            systemctl=events.service, check_health=events.health):
            with self.assertRaises(OSError):
                server.activate("old", "new")
            events.select.assert_called_once_with("old")
            events.health.assert_called_once()


if __name__ == "__main__":
    unittest.main()
