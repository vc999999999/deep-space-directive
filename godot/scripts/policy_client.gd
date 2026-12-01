extends Node
class_name PolicyClient

var server_url: String = "http://127.0.0.1:8765"
var bearer_token: String = ""
var timeout_s: float = 20.0


func _init(p_server_url: String = "http://127.0.0.1:8765", p_token: String = "") -> void:
    server_url = p_server_url.rstrip("/")
    bearer_token = p_token


func policy(snapshot: Dictionary) -> Dictionary:
    return start_request(server_url + "/v1/propose", JSON.stringify(snapshot), proposal_completed)


func start_request(url: String, body: String, callback: Callable) -> Dictionary:
    var future: Dictionary = {"completed": false, "result": {"_provider_error": "NETWORK_ERROR"}}
    var request := HTTPRequest.new()
    request.timeout = timeout_s
    add_child(request)
    future["cancel"] = func():
        request.cancel_request()
        request.queue_free()
    var headers: PackedStringArray = ["Content-Type: application/json"]
    if bearer_token != "":
        headers.append("Authorization: Bearer " + bearer_token)
    request.request_completed.connect(func(result: int, response_code: int, _headers: PackedStringArray, body: PackedByteArray):
        callback.call(future, result, response_code, body)
        request.queue_free()
    )
    var err: int = request.request(url, headers, HTTPClient.METHOD_POST, body)
    if err != OK:
        future["completed"] = true
        future["result"] = {"_provider_error": "NETWORK_ERROR"}
        request.queue_free()
    return future


func proposal_completed(future: Dictionary, result: int, response_code: int, body: PackedByteArray) -> void:
    future["completed"] = true
    if result == HTTPRequest.RESULT_TIMEOUT:
        future["result"] = {"_provider_error": "TIMEOUT"}
        return
    if result != HTTPRequest.RESULT_SUCCESS:
        future["result"] = {"_provider_error": "NETWORK_ERROR"}
        return
    if response_code < 200 or response_code >= 300:
        future["result"] = {"_provider_error": "HTTP_" + str(response_code)}
        return
    var parsed = JSON.parse_string(body.get_string_from_utf8())
    if not (parsed is Dictionary) or not parsed.has("proposal"):
        future["result"] = {"_provider_error": "INVALID_RESPONSE"}
        return
    var proposal: Dictionary = parsed["proposal"].duplicate(true)
    proposal["_source"] = parsed.get("source", "model")
    future["result"] = proposal


func transcribe(audio: PackedByteArray, filename: String, callback: Callable) -> void:
    var request := HTTPRequest.new()
    request.timeout = timeout_s
    add_child(request)
    var headers: PackedStringArray = ["Content-Type: application/octet-stream"]
    if bearer_token != "":
        headers.append("Authorization: Bearer " + bearer_token)
    var url: String = server_url + "/v1/transcribe?filename=" + filename.uri_encode()
    request.request_completed.connect(func(result: int, response_code: int, _headers: PackedStringArray, body: PackedByteArray):
        var parsed = JSON.parse_string(body.get_string_from_utf8())
        if result != HTTPRequest.RESULT_SUCCESS:
            callback.call({"error": "TIMEOUT" if result == HTTPRequest.RESULT_TIMEOUT else "NETWORK_ERROR"})
        elif response_code < 200 or response_code >= 300:
            callback.call({"error": parsed.get("error", "HTTP_" + str(response_code)) if parsed is Dictionary else "HTTP_" + str(response_code)})
        elif not (parsed is Dictionary):
            callback.call({"error": "INVALID_RESPONSE"})
        else:
            callback.call(parsed)
        request.queue_free()
    )
    var err: int = request.request_raw(url, headers, HTTPClient.METHOD_POST, audio)
    if err != OK:
        callback.call({"error": "NETWORK_ERROR"})
        request.queue_free()
