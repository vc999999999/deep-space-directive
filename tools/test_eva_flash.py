"""Exercise the loopback crew API without contacting ModelGo."""
from http.client import HTTPConnection
from io import BytesIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

import eva_service
from play_eva import Server, Web


def turn():
    return {"role": "power", "event": "外勤向你报了端口",
            "options": {"standby": "待命", "isolate_A": "隔离 A 支路", "ask_port": "问外勤"},
            "observations": {"上次操作开关": "尚未操作", "外勤口述": "洛克，A 口边上有标记。"},
            "channel": [{"speaker": "周衡", "text": "洛克，A 口边上有标记。"}]}


def completion(action, line):
    content = json.dumps({"action": action, "line": line}, ensure_ascii=False)
    return BytesIO(json.dumps({"choices": [{"finish_reason": "stop", "message": {"content": content}}]}).encode())


class CrewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with patch("play_eva.modelgo_api_key", return_value="unit-test-key"):
            cls.server = Server(("127.0.0.1", 0), Web)
        cls.thread = Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def call(self, path, data=None, headers=None):
        connection = HTTPConnection(*self.server.server_address, timeout=2)
        try:
            connection.request("GET" if data is None else "POST", path,
                               None if data is None else json.dumps(data), headers or {})
            response = connection.getresponse()
            return response.status, json.load(response)
        finally:
            connection.close()

    def test_survey_media_revalidates_after_a_scene_update(self):
        for path, headers, status in [
            ("/assets/survey-panel.webp", {}, 200),
            ("/assets/shots/survey-approach.mp4", {"Range": "bytes=0-15"}, 206),
            ("/assets/arrival-end.jpg", {}, 404),
        ]:
            with self.subTest(path=path):
                connection = HTTPConnection(*self.server.server_address, timeout=2)
                try:
                    connection.request("GET", path, headers=headers)
                    response = connection.getresponse()
                    response.read()
                    self.assertEqual(response.status, status)
                    if status != 404:
                        self.assertEqual(response.getheader("Cache-Control"), "no-cache")
                finally:
                    connection.close()

    def test_env_overrides_project_file(self):
        with TemporaryDirectory() as folder:
            env = Path(folder) / ".env"
            with patch.object(eva_service, "ENV_FILE", env), patch.dict(os.environ, clear=True):
                self.assertEqual(eva_service.modelgo_api_key(), "")
                env.write_text('IMAGE_API_KEY=unrelated\nMODELGO_API_KEY="file-test-key"\n')
                self.assertEqual(eva_service.modelgo_api_key(), "file-test-key")
                os.environ["MODELGO_API_KEY"] = "env-test-key"
                self.assertEqual(eva_service.modelgo_api_key(), "env-test-key")

    def test_health_and_unconfigured_service(self):
        status, health = self.call("/health")
        self.assertEqual(status, 200)
        self.assertIs(health["crew"], True)
        self.assertEqual(health["crew_model"], "glm-5.3-flash")
        self.assertEqual(health["slice_crew_model"], "qwen3.8-flash")
        self.assertNotIn("unit-test-key", json.dumps(health))
        with patch.object(self.server, "crew_key", ""), patch("eva_service.build_opener") as opener:
            self.assertIs(self.call("/health")[1]["crew"], False)
            self.assertIsNone(self.call("/health")[1]["crew_model"])
            self.assertIsNone(self.call("/health")[1]["slice_crew_model"])
            self.assertEqual(self.call("/crew", turn())[0], 503)
            opener.assert_not_called()

    @patch("eva_service.build_opener")
    def test_remote_turn_contains_only_intended_context(self, opener):
        data = turn()
        data["channel"][0]["speaker"] = "你"  # Earlier clients used the player's UI label.
        data["faultPort"] = data["channel"][0]["extra"] = "private-test-marker"
        opener.return_value.open.return_value = completion("isolate_A", "")
        self.assertEqual(self.call("/crew", data), (200, {"action": "isolate_A", "line": ""}))
        req, = opener.return_value.open.call_args.args
        payload = json.loads(req.data)
        self.assertEqual(req.full_url, "https://api.modelgo.com/v1/chat/completions")
        self.assertEqual(req.get_header("Authorization"), "Bearer unit-test-key")
        self.assertEqual(payload["model"], "glm-5.3-flash")
        self.assertEqual(payload["response_format"], {"type": "json_object"})
        self.assertEqual(payload["reasoning_effort"], "none")
        self.assertEqual(json.loads(payload["messages"][1]["content"])["channel"], turn()["channel"])
        self.assertNotIn("private-test-marker", req.data.decode())
        self.assertNotIn("unit-test-key", req.data.decode())

    @patch("eva_service.build_opener")
    def test_wiring_turn_uses_the_current_handoff_and_leaves_diagnosis_behind(self, opener):
        data = dict(turn(), role="control", event="端口已隔离，当前是接线作业。最近交接：B 路断开。",
                    observations={"外侧电压表": "可复核", "已验零": False},
                    options={"standby": "等一下", "verify": "独立验零"})
        opener.return_value.open.return_value = completion("verify", "我来量。")
        self.assertEqual(self.call("/crew", data), (200, {"action": "verify", "line": "我来量。"}))
        req, = opener.return_value.open.call_args.args
        system, context = json.loads(req.data)["messages"]
        self.assertNotIn(eva_service.SURVEY_INSTRUCTIONS, system["content"])
        self.assertEqual(json.loads(context["content"])["event"], data["event"])

    @patch("eva_service.build_opener")
    def test_preflight_and_reported_clamp_are_distinct_from_private_repair_memory(self, opener):
        for role, readings in [
            ("power", {"工前通联": "等待舱外服回波", "备用支路": "尚未接入"}),
            ("control", {"工前通联": "已确认回波", "应急门电源": "留作返舱"}),
            ("power", {"上班的线夹": "上一班垫过胶", "周衡最近的线夹口述": "垫胶翘起来了。"}),
            ("control", {"锁环旁路已接入": True, "周衡最近的线夹口述": "更正，垫胶压平了。",
                         "已交接的隔离支路": "B"}),
        ]:
            with self.subTest(role=role, readings=readings):
                opener.return_value.open.return_value = completion("standby", "")
                data = dict(turn(), role=role, observations=readings, options={"standby": "等"})
                self.assertEqual(self.call("/crew", data)[0], 200)
                req, = opener.return_value.open.call_args.args
                system, context = json.loads(req.data)["messages"]
                self.assertNotIn(eva_service.SURVEY_INSTRUCTIONS, system["content"])
                self.assertEqual(json.loads(context["content"])["observations"], readings)

        _, context = eva_service.crew_turn(dict(turn(), role="control", observations={"控制台有备用电": False},
                                                options={"standby": "等"}))
        self.assertEqual(context["observations"], {"锁环旁路已接入": False})

    @patch("eva_service.build_opener")
    def test_station_gates_and_line_filter(self, opener):
        for action, line, expected in [
            ("standby", "怎么了？", (200, {"action": "standby", "line": "怎么了？"})),
            ("standby", "嗯" * 32, (200, {"action": "standby", "line": "嗯" * 32})),
            ("isolate_A", turn()["channel"][0]["text"], (200, {"action": "isolate_A", "line": ""})),
            ("isolate_A", "嗯" * 70, (200, {"action": "isolate_A", "line": ""})),
            ("isolate_B", "", (503, {"error": "inference_unavailable"})),
            ("get_fault_port", "", (503, {"error": "inference_unavailable"})),
            ("test", "", (503, {"error": "inference_unavailable"})),
        ]:
            with self.subTest(action=action, line=line):
                opener.return_value.open.return_value = completion(action, line)
                self.assertEqual(self.call("/crew", turn()), expected)

    @patch("eva_service.build_opener")
    def test_stations_receive_independent_turns_after_a_failed_switch(self, opener):
        report = {"speaker": "周衡", "text": "刚才看错了，我再看一眼。"}
        power = dict(turn(), event="配电台记录到开关动作。", channel=[report],
                     observations={"上次操作开关": "A，开关已动作", "外勤口述": report["text"]})
        control = dict(turn(), role="control", event="故障总表仍然非零。", channel=[report],
                       observations={"外侧故障总表": "非零，开关动作后仍未消除", "外勤口述": report["text"]})
        for data, question in [(power, "你看看标记贴在哪个字母旁边？"), (control, "再认一下字母？")]:
            data["options"] = {"standby": "待命", "ask_port": "问外勤", "check": "看本地仪表"}
            opener.return_value.open.return_value = completion("ask_port", question)
            self.assertEqual(self.call("/crew", data), (200, {"action": "ask_port", "line": question}))
            req, = opener.return_value.open.call_args.args
            messages = json.loads(req.data)["messages"]
            self.assertEqual([m["role"] for m in messages], ["system", "user"])
            self.assertIn(eva_service.PERSONAS[data["role"]], messages[0]["content"])
            self.assertEqual(json.loads(messages[1]["content"]), {k: v for k, v in data.items() if k != "role"})
        self.assertEqual(opener.return_value.open.call_count, 2)

    @patch("eva_service.build_opener")
    def test_branch_actions_require_power_desk_and_a_current_option(self, opener):
        for port in "ABC":
            action = "isolate_" + port
            data = dict(turn(), options={"standby": "待命", action: "扳 " + port})
            opener.return_value.open.return_value = completion(action, "")
            self.assertEqual(self.call("/crew", data), (200, {"action": action, "line": ""}))
            with self.subTest(port=port):
                previous = opener.return_value.open.call_count
                data.update(role="control", observations={})
                self.assertEqual(self.call("/crew", data)[0], 400)
                self.assertEqual(opener.return_value.open.call_count, previous)
                del data["options"][action]
                opener.return_value.open.return_value = completion(action, "")
                self.assertEqual(self.call("/crew", data)[0], 503)

    @patch("eva_service.build_opener")
    def test_slice_actions_memory_and_blind_spots(self, opener):
        readings = {"切片": True, "本站记忆": [{"at": "上一班", "observation": "负载曲线稳定", "action": "带载",
                    "outcome": "通过", "unverified": "看不见夹口", "source": "instrument"}],
                    "主路": "隔离", "插接检测触点": "常亮", "盖板": "闭合", "应用继电器": "reserved",
                    "负载曲线": "空载", "母线余量": 1, "门电预留": False, "试电预留": True}
        data = dict(turn(), observations=readings,
                    options={"standby": "等待", "request": "申请试电", "load": "带载"})
        opener.return_value.open.return_value = completion("load", "这一格我用来试。")
        self.assertEqual(self.call("/crew", data), (200, {"action": "load", "line": "这一格我用来试。"}))
        req, = opener.return_value.open.call_args.args
        system, context = json.loads(req.data)["messages"]
        self.assertIn(eva_service.SLICE_INSTRUCTIONS, system["content"])
        self.assertIn("request 是打出试电申请信号，不用等借电", system["content"])
        self.assertEqual(json.loads(req.data)["model"], "qwen3.8-flash")
        self.assertEqual(json.loads(context["content"])["observations"], readings)

        opener.return_value.open.return_value = completion("standby", "嗯" * 29)
        self.assertEqual(self.call("/crew", data), (200, {"action": "standby", "line": ""}))

    @patch("eva_service.build_opener")
    def test_slice_rejects_cross_station_and_private_observations(self, opener):
        base = dict(turn(), observations={"切片": True, "母线余量": 1}, options={"standby": "等待"})
        for role, key, value in [
            ("power", "氧量秒", 70), ("power", "系绳位置", "舱门未扣"),
            ("control", "负载曲线", "稳定"), ("control", "主路", "隔离"),
            ("power", "夹口深浅", "深插"), ("control", "垫片", "已压平"),
        ]:
            with self.subTest(role=role, key=key):
                data = dict(base, role=role, observations={"切片": True, key: value})
                self.assertEqual(self.call("/crew", data)[0], 400)
        data = dict(base, observations={"切片": True, "本站记忆": [{"at": "本班", "observation": "x"}]})
        self.assertEqual(self.call("/crew", data)[0], 400)
        opener.assert_not_called()

    @patch("eva_service.build_opener")
    def test_rejects_private_and_cross_station_observations(self, opener):
        for role, key, value in [
            ("power", "故障端口", "C"), ("control", "上次操作开关", "A"),
            ("power", "外侧故障总表", "非零"), ("control", "已验零", "true"),
            ("control", "上班的线夹", "上一班垫过胶"), ("power", "应急门电源", "留作返舱"),
            ("power", "外勤口述", {"faultPort": "C"}),
        ]:
            with self.subTest(role=role, key=key):
                data = dict(turn(), role=role, observations={key: value}, options={"standby": "待命"})
                self.assertEqual(self.call("/crew", data)[0], 400)
        opener.assert_not_called()

    @patch("eva_service.build_opener")
    def test_rejects_untrusted_host_origin_and_invalid_turn(self, opener):
        for headers in ({"Host": "other.example", "Origin": "http://other.example"},
                        {"Origin": "https://other.example"}):
            self.assertEqual(self.call("/crew", turn(), headers)[0], 403)
        data = turn()
        data["options"]["verify"] = "跨工位验电"
        for invalid in (data, dict(turn(), observations=[]), dict(turn(), channel=[{}]),
                        dict(turn(), options={"standby": "待命", "isolate": "绕过支路隔离"}), []):
            self.assertEqual(self.call("/crew", invalid)[0], 400)
        opener.assert_not_called()

    @patch("eva_service.build_opener")
    def test_redirect_fails_without_forwarding_credentials(self, opener):
        opener.return_value.open.side_effect = HTTPError(eva_service.CREW_ENDPOINT, 302, "redirect",
                                                          {"Location": "https://other.example"}, BytesIO())
        self.assertEqual(self.call("/crew", turn()), (503, {"error": "inference_unavailable"}))
        handler, = opener.call_args.args
        self.assertIsNone(handler.redirect_request(None, None, 302, "", {}, "https://other.example"))
        opener.return_value.open.assert_called_once()

    @patch("eva_service.build_opener")
    def test_saturated_service_falls_back_immediately(self, opener):
        while self.server.crew_slots.acquire(blocking=False):
            self.addCleanup(self.server.crew_slots.release)
        self.assertEqual(self.call("/crew", turn()), (503, {"error": "crew_busy"}))
        opener.assert_not_called()


if __name__ == "__main__":
    unittest.main()
