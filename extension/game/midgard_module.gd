extends Node

# Hot-swappable cheat module. The loader keeps the feature state and replaces
# this node when the extension sends new source code.

var loader: Node
var features_ref = null
var next_level_at := 0.0
var next_continue_at := 0.0
var local_features := {
	"enabled": true,
	"map_attack": false,
	"map_vacuum": false,
	"auto_pickup": false,
	"invincible": false,
	"no_cooldown": false,
	"auto_continue": false,
	"auto_loop": false,
	"auto_interact": false,
	"auto_next_portal": false,
	"auto_quest": true,
	"auto_checks": true,
	"autopilot": false,
	"damage_boost": false,
	"damage_mult": 10.0,
	"job_choice": "none",
	"chest_choice": "none",
}
var next_interact_at := 0.0
var next_next_portal_at := 0.0
var next_loop_at := 0.0
var next_portal_scan_at := 0.0
var next_checks_at := 0.0
var next_job_ui_at := 0.0
var next_chest_at := 0.0
var portal_context_until := 0.0
var was_enabled := true
var pending_uncheck := false

func _ready() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
	process_priority = 1000
	print("[MC] module ready")

func _features() -> Dictionary:
	if features_ref is Dictionary:
		var out := local_features.duplicate()
		for k in features_ref.keys():
			out[k] = features_ref[k]
		return out
	return local_features

func _main() -> Node:
	return get_tree().root.get_node_or_null("Main")

func _player(m: Node) -> Node:
	if m == null:
		return null
	var hs = m.get("heroes")
	if hs is Array and hs.size() > 0:
		return hs[0]
	return null

func _send_key(code: int) -> void:
	var ev := InputEventKey.new()
	ev.keycode = code
	ev.physical_keycode = code
	ev.pressed = true
	Input.parse_input_event(ev)
	var ev2 := InputEventKey.new()
	ev2.keycode = code
	ev2.physical_keycode = code
	ev2.pressed = false
	Input.parse_input_event(ev2)

func _restore_defaults(m: Node, p: Node) -> void:
	p.set("area_mult", 1.0)
	p.set("area_over", 0.0)
	p.set("cd_mult", 1.0)
	p.set("magnet", 5.0)
	p.set("pickup_area", 1.0)
	p.set("dodge", 0.0)
	p.set("perfect_dodge", 0.0)
	p.set("shield", 0.0)
	p.set("aegis_charges", 0)
	p.set("revives", 0)
	p.set("dmg_mult", 1.0)
	p.set("dmg_sum", 1.0)
	if m != null:
		m.set("autopilot", false)
	print("[MC] plugin disabled; defaults restored")

func _process(_dt: float) -> void:
	var m := _main()
	if m == null:
		return
	var p := _player(m)
	if p == null:
		return
	var f := _features()
	if not bool(f.get("enabled", true)):
		if was_enabled:
			_restore_defaults(m, p)
			was_enabled = false
			pending_uncheck = true
		if pending_uncheck and Time.get_ticks_msec() > next_checks_at:
			next_checks_at = Time.get_ticks_msec() + 1000
			if _set_check("隨機選擇", false) or _set_check("Elegir al azar", false):
				pending_uncheck = false
		return
	was_enabled = true
	if f.get("autopilot", false):
		m.set("autopilot", true)
	if f.get("auto_checks", false) and Time.get_ticks_msec() > next_checks_at:
		next_checks_at = Time.get_ticks_msec() + 500
		_auto_checks()
	var jc := str(f.get("job_choice", "none"))
	if jc == "left" or jc == "right":
		var jp := 0 if jc == "left" else 1
		if int(p.get("job_path")) != jp:
			p.set("job_path", jp)
			print("[MC] job_path=", jp)
		_auto_job_ui(jc)
	_auto_chest(f)
	if f.get("invincible", false):
		p.set("dodge", 1.0)
		p.set("perfect_dodge", 1.0)
		p.set("shield", 99999.0)
		p.set("aegis_charges", 99)
		p.set("revives", 99)
	if f.get("no_cooldown", false):
		p.set("cd_mult", 0.0)
		var sk = p.get("skills")
		if sk is Dictionary:
			for k in sk.keys():
				var v = sk[k]
				if v is Dictionary:
					v["cd"] = 0.0
	if f.get("damage_boost", false):
		var mult := float(f.get("damage_mult", 10.0))
		p.set("dmg_mult", mult)
		p.set("dmg_sum", mult)
	if f.get("auto_pickup", false) or f.get("map_vacuum", false):
		p.set("magnet", 9999.0)
		p.set("pickup_area", 999.0)
		var ps = m.get("pickups")
		if ps is Array:
			for pick in ps:
				if pick is Dictionary:
					pick["pull"] = true
					if f.get("map_vacuum", false):
						var node = pick.get("node")
						if node is Node3D:
							node.global_position = p.global_position
	if f.get("map_attack", false):
		p.set("area_mult", 9999.0)
		p.set("area_over", 9999.0)
	if f.get("auto_continue", false):
		_auto_continue(m, p)
	if f.get("auto_interact", false):
		_auto_interact(m, p, f)
	if f.get("auto_next_portal", false):
		_auto_next_portal(m, p)
	if f.get("auto_loop", false):
		_auto_loop(m)

func _auto_continue(m: Node, p: Node) -> void:
	var pending := int(p.get("pending_levels"))
	var offer = p.get("offer")
	var now := Time.get_ticks_msec()
	if pending > 0 and offer is Array and offer.size() > 0 and now > next_level_at:
		next_level_at = now + 350
		_send_key(KEY_1)
		return
	if bool(m.get("running")) and now > next_continue_at and _press_reward_continue():
		next_continue_at = now + 700
		return
	if not _features().get("auto_loop", false) and float(m.get("time")) > 0.0 and not bool(m.get("running")) and now > next_continue_at:
		if _press_continue_button():
			next_continue_at = now + 700

func _press_buttons(keywords: Array) -> bool:
	for b in get_tree().root.find_children("*", "BaseButton", true, false):
		if b is BaseButton and b.is_visible_in_tree():
			var txt := str(b.get("text")).to_lower()
			if txt.is_empty():
				continue
			for k in keywords:
				if txt.contains(str(k).to_lower()):
					b.emit_signal("pressed")
					print("[MC] pressed: ", txt)
					return true
	return false

func _press_continue_button() -> bool:
	return _press_buttons(["continuar", "continue", "繼續", "seguir", "siguiente"])

func _pause_menu_visible() -> bool:
	for b in get_tree().root.find_children("*", "BaseButton", true, false):
		if b is BaseButton and b.is_visible_in_tree():
			var t := str(b.get("text"))
			if t.contains("放棄本局") or t.contains("隱藏選單") or t.contains("回報"):
				return true
	return false

func _press_reward_continue() -> bool:
	if _pause_menu_visible():
		return false
	for b in get_tree().root.find_children("*", "BaseButton", true, false):
		if b is BaseButton and b.is_visible_in_tree():
			var t := str(b.get("text")).to_lower()
			if t.contains("繼續") or t.contains("continuar") or t.contains("continue") or t.contains("seguir"):
				b.emit_signal("pressed")
				print("[MC] reward continue: ", t)
				return true
	return false

func _auto_checks() -> void:
	for b in get_tree().root.find_children("*", "CheckBox", true, false):
		if b is CheckBox and b.is_visible_in_tree():
			var t := str(b.get("text"))
			if t.contains("隨機選擇") or t.contains("Elegir al azar"):
				if not b.button_pressed:
					b.set_pressed_no_signal(true)
					b.emit_signal("toggled", true)
					print("[MC] auto check: ", t)

func _auto_job_ui(jc: String) -> bool:
	if Time.get_ticks_msec() < next_job_ui_at:
		return false
	var cards := []
	for b in get_tree().root.find_children("*", "BaseButton", true, false):
		if b is BaseButton and b.is_visible_in_tree() and b is Control:
			var t := str(b.get("text"))
			if t.is_empty() and b.size.x > 200.0 and b.size.y > 200.0:
				cards.append(b)
	if cards.size() != 2:
		return false
	cards.sort_custom(func(a, b): return a.global_position.x < b.global_position.x)
	var target = cards[0] if jc == "left" else cards[1]
	next_job_ui_at = Time.get_ticks_msec() + 1000
	target.emit_signal("pressed")
	print("[MC] job card pressed: ", jc)
	return true

func _auto_chest(f: Dictionary) -> void:
	var choice := str(f.get("chest_choice", "none"))
	if choice != "left" and choice != "right" and choice != "random":
		return
	var now := Time.get_ticks_msec()
	if now < next_chest_at:
		return
	var buttons := []
	for b in get_tree().root.find_children("*", "BaseButton", true, false):
		if b is BaseButton and b.is_visible_in_tree():
			var t := str(b.get("text"))
			if t.contains("選擇這條路") or t.contains("Elegir este camino") or t.contains("Choose this path"):
				buttons.append(b)
	if buttons.size() < 2:
		return
	buttons.sort_custom(func(a, b): return a.global_position.x < b.global_position.x)
	var idx := 0
	if choice == "right":
		idx = 1
	elif choice == "random":
		idx = randi() % 2
	next_chest_at = now + 1200
	var target = buttons[idx]
	target.emit_signal("pressed")
	print("[MC] chest choice ", choice, " -> ", idx)

func _set_check(substr: String, value: bool) -> bool:
	for b in get_tree().root.find_children("*", "CheckBox", true, false):
		if b is CheckBox and b.is_visible_in_tree() and str(b.get("text")).contains(substr):
			b.set_pressed_no_signal(value)
			b.emit_signal("toggled", value)
			print("[MC] check ", substr, "=", value)
			return true
	return false

func _finite_vec(v: Vector3) -> bool:
	return absf(v.x) < 1e12 and absf(v.y) < 1e12 and absf(v.z) < 1e12

func _try_quest() -> bool:
	var accept = null
	var decline := false
	for b in get_tree().root.find_children("*", "BaseButton", true, false):
		if b is BaseButton and b.is_visible_in_tree():
			var t := str(b.get("text")).to_lower()
			if t.is_empty():
				continue
			if t.contains("我來幫忙") or t.contains("我來幫") or t.contains("te ayudo") or t.contains("ayudar") or t.contains("aceptar") or t.contains("acepto") or t.contains("接受") or t.contains("接下"):
				accept = b
			if t.contains("先不要") or t.contains("ahora no") or t.contains("拒絕") or t.contains("cancelar"):
				decline = true
	if accept == null:
		return false
	var at := str(accept.get("text")).to_lower()
	if at.contains("我來幫忙") or at.contains("我來幫") or at.contains("te ayudo") or decline:
		accept.emit_signal("pressed")
		print("[MC] quest accept: ", accept.get("text"))
		return true
	return false

func _auto_interact(m: Node, p: Node, f: Dictionary) -> void:
	var now := Time.get_ticks_msec()
	if now < next_interact_at:
		return
	next_interact_at = now + 500
	if f.get("auto_quest", false) and _try_quest():
		return
	var context := false
	var mvp := get_tree().root.get_node_or_null("Main/MvpRaid")
	if mvp != null:
		var state := str(mvp.get("state"))
		var mvp_id := str(mvp.get("mvp"))
		if state != "idle" and not state.is_empty():
			context = true
		if not mvp_id.is_empty():
			context = true
		if bool(mvp.get("portal_sealed")) and mvp.has_method("unseal_portal"):
			mvp.call("unseal_portal")
			context = true
		var pp = _next_portal_target(m)
		if pp is Vector3 and _finite_vec(pp):
			context = true
			if p is Node3D:
				p.global_position = pp
				print("[MC] portal jump")
		elif context and mvp.has_method("to_center"):
			mvp.call("to_center")
			print("[MC] portal center")
	if not context and now > next_portal_scan_at:
		next_portal_scan_at = now + 2000
		for n in get_tree().root.find_children("*", "", true, false):
			if not (n is Node3D) or not n.is_visible_in_tree():
				continue
			var s = n.get_script()
			if s is Script and s.resource_path.findn("portal") >= 0:
				var pos: Vector3 = n.global_position
				if _finite_vec(pos) and p is Node3D:
					p.global_position = pos
					print("[MC] portal node jump ", n.get_path())
					context = true
					break
	if context:
		portal_context_until = now + 10000
	if _press_buttons(["entrar", "entra", "enter", "進入", "进入", "join", "unirse", "傳送", "传"]):
		return
	if now < portal_context_until:
		_press_buttons(["continuar", "continue", "siguiente", "seguir", "確認", "確定", "aceptar", "sí", "是", "好", "ok", "下一", "繼續"])

func _next_portal_target(m: Node) -> Variant:
	for n in get_tree().root.find_children("*", "Label3D", true, false):
		if not n.is_visible_in_tree():
			continue
		var t := str(n.get("text"))
		var low := t.to_lower()
		if low.findn("nifl") < 0 and t.findn("尼芙") < 0:
			continue
		var target: Node3D = null
		var par = n.get_parent()
		if par is Node3D:
			target = par
		elif n is Node3D:
			target = n
		if target == null:
			continue
		var pos: Vector3 = target.global_position
		if _finite_vec(pos):
			return pos
	for n in get_tree().root.find_children("*", "Label3D", true, false):
		if not n.is_visible_in_tree():
			continue
		var t2 := str(n.get("text"))
		if t2.findn("MVP") < 0 and t2.to_lower().findn("mvp") < 0:
			continue
		var target2: Node3D = null
		var par2 = n.get_parent()
		if par2 is Node3D:
			target2 = par2
		elif n is Node3D:
			target2 = n
		if target2 == null:
			continue
		var pos2: Vector3 = target2.global_position
		if _finite_vec(pos2):
			return pos2
	var mvp := get_tree().root.get_node_or_null("Main/MvpRaid")
	if mvp != null:
		var bp = mvp.get("portal_pos")
		if bp is Vector3 and _finite_vec(bp):
			return bp
	return null

func _auto_next_portal(m: Node, p: Node) -> void:
	var now := Time.get_ticks_msec()
	if now < next_next_portal_at:
		return
	next_next_portal_at = now + 400
	var mvp := get_tree().root.get_node_or_null("Main/MvpRaid")
	if mvp != null:
		var state := str(mvp.get("state"))
		if state == "idle" or state.is_empty():
			return
	var pp = _next_portal_target(m)
	if not (pp is Vector3 and _finite_vec(pp)):
		return
	if p is Node3D and p.global_position.distance_to(pp) > 1.0:
		p.global_position = pp
		print("[MC] next portal jump")
	if _press_buttons(["entrar", "entra", "enter", "進入", "进入", "join", "unirse", "傳送", "传"]):
		return
	_press_buttons(["continuar", "continue", "siguiente", "seguir", "確認", "確定", "aceptar", "sí", "是", "好", "ok", "下一", "繼續"])

func _auto_loop(m: Node) -> void:
	var now := Time.get_ticks_msec()
	if now < next_loop_at:
		return
	if float(m.get("time")) <= 0.0 or bool(m.get("running")):
		return
	next_loop_at = now + 1200
	if _press_buttons(["rebirth", "renacer", "輪迴", "轉生"]):
		return
	if _press_buttons(["seguro", "confirmar", "sí", "是"]):
		return
	_press_buttons(["continuar", "continue", "siguiente", "seguir", "下一", "繼續", "retry", "再來", "再玩", "重新開始", "重新挑戰", "重新遊戲", "再次挑戰", "play again", "volver a jugar", "reintentar", "otra vez"])

func _dump_methods(n: Node) -> void:
	if n == null:
		print("[MC] no node")
		return
	var s = n.get_script()
	print("[MC] methods ", n.get_path(), " script=", (s.resource_path if s is Script else ""))
	if s is Script:
		for m in s.get_script_method_list():
			var nm := str(m.name)
			if nm.begins_with("@") or nm.begins_with("_"):
				continue
			print("[MC]   ", nm, " args=", m.args.size())

func _dump_methods_all(n: Node) -> void:
	if n == null:
		print("[MC] no node")
		return
	var s = n.get_script()
	print("[MC] methodsall ", n.get_path(), " script=", (s.resource_path if s is Script else ""))
	if s is Script:
		for m in s.get_script_method_list():
			print("[MC]   ", m.name, " args=", m.args.size())

func _getprop(cmd: String) -> void:
	var parts := cmd.split(":")
	if parts.size() < 3:
		return
	var n := get_tree().root.get_node_or_null(parts[1])
	if n == null:
		print("[MC] no node ", parts[1])
		return
	var v = n.get(parts[2])
	if v is Node:
		print("[MC] ", parts[1], ".", parts[2], "=", v.get_path(), " class=", v.get_class())
	else:
		print("[MC] ", parts[1], ".", parts[2], "=", v)

func _parse(s: String) -> Variant:
	if s == "true":
		return true
	if s == "false":
		return false
	if s.is_valid_int():
		return s.to_int()
	if s.is_valid_float():
		return s.to_float()
	return s

func _setprop(cmd: String) -> void:
	var parts := cmd.split(":")
	if parts.size() < 4:
		print("[MC] setprop needs path:prop:value")
		return
	var n := get_tree().root.get_node_or_null(parts[1])
	if n == null:
		print("[MC] no node ", parts[1])
		return
	n.set(parts[2], _parse(parts[3]))
	print("[MC] set ", parts[1], ".", parts[2], "=", n.get(parts[2]))

func _call(cmd: String) -> void:
	var parts := cmd.split(":")
	if parts.size() < 3:
		return
	var n := get_tree().root.get_node_or_null(parts[1])
	if n == null:
		print("[MC] no node ", parts[1])
		return
	var meth := parts[2]
	if not n.has_method(meth):
		print("[MC] no method ", meth)
		return
	if parts.size() >= 4:
		n.call(meth, _parse(parts[3]))
	else:
		n.call(meth)
	print("[MC] called ", parts[1], ".", meth)

func _dump_props(n: Node) -> void:
	if n == null:
		print("[MC] no node")
		return
	print("[MC] props ", n.get_path(), " script=", (n.get_script().resource_path if n.get_script() is Script else ""))
	for p in n.get_property_list():
		var pn := str(p.name)
		if pn.begins_with("_") or pn.begins_with("process_") or pn in ["script", "name", "owner", "multiplayer", "process_mode", "process_priority", "process_physics_priority", "process_thread_group", "physics_interpolation_mode", "auto_translate_mode", "editor_description", "unique_name_in_owner", "scene_file_path", "scene_unique_id"]:
			continue
		var v = n.get(pn)
		if typeof(v) in [TYPE_OBJECT, TYPE_CALLABLE, TYPE_SIGNAL, TYPE_RID]:
			continue
		print("[MC]   ", pn, " = ", v)

func _find(substr: String) -> void:
	for n in get_tree().root.find_children("*", "", true, false):
		var s = n.get_script()
		if s is Script and s.resource_path.findn(substr) >= 0:
			print("[MC] found ", n.get_path(), " script=", s.resource_path)

func _findjson(substr: String) -> void:
	var arr := []
	for n in get_tree().root.find_children("*", "", true, false):
		var s = n.get_script()
		var script_hit: bool = s is Script and s.resource_path.findn(substr) >= 0
		var name_hit: bool = str(n.name).to_lower().findn(substr.to_lower()) >= 0
		if script_hit or name_hit:
			var item := {"path": str(n.get_path()), "name": str(n.name), "script": (s.resource_path if s is Script else "")}
			if n is Node3D:
				item["pos"] = str(n.global_position)
			for p in n.get_property_list():
				var pn := str(p.name)
				if pn == "portals" or pn.findn("portal") >= 0:
					item[pn] = str(n.get(pn))
			arr.append(item)
	if OS.has_feature("web"):
		JavaScriptBridge.eval("window.__mcFind = %s;" % JSON.stringify(arr))

func cmd(args: Array) -> void:
	var cmd := str(args[0]) if args.size() > 0 else ""
	if cmd.begins_with("set:"):
		var parts := cmd.split(":")
		if parts.size() >= 3:
			var key := parts[1]
			if local_features.has(key) and key != "damage_mult":
				local_features[key] = (parts[2] == "1" or parts[2] == "true")
				print("[MC] local feature ", key, "=", local_features[key])
				return
	if cmd.begins_with("setnum:"):
		var parts := cmd.split(":")
		if parts.size() >= 3 and parts[1] == "damage_mult":
			local_features["damage_mult"] = clampf(float(parts[2]), 1.0, 100.0)
			print("[MC] local damage_mult=", local_features["damage_mult"])
			return
	if cmd.begins_with("setstr:"):
		var parts := cmd.split(":")
		if parts.size() >= 3:
			local_features[parts[1]] = parts[2]
			print("[MC] local ", parts[1], "=", parts[2])
			return
	if cmd == "dump":
		print("[MC] features=", features_ref)
		var m := _main()
		var p := _player(m)
		if p != null:
			print("[MC] player=", p.get_path(), " hp=", p.get("hp"), "/", p.get("max_hp"), " tampered=", p.get("tampered"), " dmg=", p.get("dmg_mult"))
	elif cmd == "enemies":
		var m := _main()
		if m != null:
			var es = m.get("enemies")
			print("[MC] enemies=", es.size() if es is Array else -1)
	elif cmd == "pickups":
		var m := _main()
		if m != null:
			print("[MC] pickups=", m.get("pickups"))
	elif cmd == "buttons":
		for b in get_tree().root.find_children("*", "BaseButton", true, false):
			if b is BaseButton and b.is_visible_in_tree():
				print("[MC] button ", b.get_path(), " text=", b.get("text"))
	elif cmd == "buttonsjson":
		var arr := []
		for b in get_tree().root.find_children("*", "BaseButton", true, false):
			if b is BaseButton and b.is_visible_in_tree():
				var checked = null
				if b is CheckBox:
					checked = b.button_pressed
				var rect = null
				if b is Control:
					rect = {"x": b.global_position.x, "y": b.global_position.y, "w": b.size.x, "h": b.size.y}
				arr.append({"path": str(b.get_path()), "text": str(b.get("text")), "checked": checked, "rect": rect})
		if OS.has_feature("web"):
			JavaScriptBridge.eval("window.__mcButtons = %s;" % JSON.stringify(arr))
	elif cmd == "diag":
		_diag()
	elif cmd == "diagjson":
		_diagjson()
	elif cmd == "labelsjson":
		_labelsjson()
	elif cmd.begins_with("methods:"):
		_dump_methods(get_tree().root.get_node_or_null(cmd.substr(8)))
	elif cmd.begins_with("methodsall:"):
		_dump_methods_all(get_tree().root.get_node_or_null(cmd.substr(11)))
	elif cmd.begins_with("props:"):
		_dump_props(get_tree().root.get_node_or_null(cmd.substr(6)))
	elif cmd.begins_with("check:"):
		var parts := cmd.split(":")
		if parts.size() >= 3:
			_set_check(parts[1], parts[2] == "1")
	elif cmd.begins_with("getprop:"):
		_getprop(cmd)
	elif cmd.begins_with("setprop:"):
		_setprop(cmd)
	elif cmd.begins_with("call:"):
		_call(cmd)
	elif cmd.begins_with("find:"):
		_find(cmd.substr(5))
	elif cmd.begins_with("findjson:"):
		_findjson(cmd.substr(9))

func _diag() -> void:
	var m := _main()
	var p := _player(m)
	print("[MC] Main=", m, " player=", p)
	if p != null:
		print("[MC] player path=", p.get_path(), " hp=", p.get("hp"), " level=", p.get("level"), " dmg_mult=", p.get("dmg_mult"), " cd_mult=", p.get("cd_mult"), " magnet=", p.get("magnet"), " tampered=", p.get("tampered"))
	if m != null:
		var es = m.get("enemies")
		var ps = m.get("pickups")
		print("[MC] enemies=", es.size() if es is Array else -1, " pickups=", ps.size() if ps is Array else -1, " kills=", m.get("kills"), " time=", m.get("time"))

func _labelsjson() -> void:
	var arr := []
	for n in get_tree().root.find_children("*", "", true, false):
		var txt := ""
		if n is Label3D:
			txt = str(n.text)
		elif n is Label or n is RichTextLabel:
			txt = str(n.text)
		else:
			continue
		if txt.is_empty() or not n.is_visible_in_tree():
			continue
		var low := txt.to_lower()
		if low.findn("nifl") < 0 and txt.findn("尼芙") < 0 and txt.findn("返回地圖") < 0 and low.findn("volver") < 0 and low.findn("hel") < 0:
			continue
		var item := {"path": str(n.get_path()), "text": txt, "class": n.get_class()}
		if n is Node3D:
			item["pos"] = str(n.global_position)
		var par = n.get_parent()
		if par is Node3D:
			item["parent_path"] = str(par.get_path())
			item["parent_pos"] = str(par.global_position)
		arr.append(item)
	if OS.has_feature("web"):
		JavaScriptBridge.eval("window.__mcLabels = %s;" % JSON.stringify(arr))

func _diagjson() -> void:
	var d := {}
	var m := _main()
	var p := _player(m)
	if p != null:
		d["player_path"] = str(p.get_path())
		d["level"] = p.get("level")
		d["class_level"] = p.get("class_level")
		d["job_path"] = p.get("job_path")
		d["job2"] = p.get("job2")
		d["job_auto_skill"] = p.get("job_auto_skill")
		d["auto_job"] = p.get("auto_job")
		d["reborn"] = p.get("reborn")
		d["enabled"] = _features().get("enabled", true)
		d["job_choice"] = _features().get("job_choice", "none")
		d["f_auto_next"] = _features().get("auto_next_portal", false)
		d["f_auto_interact"] = _features().get("auto_interact", false)
		d["f_auto_continue"] = _features().get("auto_continue", false)
		d["f_auto_checks"] = _features().get("auto_checks", false)
		d["player_pos"] = str(p.global_position)
		d["dmg_mult"] = p.get("dmg_mult")
		d["cd_mult"] = p.get("cd_mult")
		d["magnet"] = p.get("magnet")
		d["dodge"] = p.get("dodge")
		d["area_mult"] = p.get("area_mult")
		var look = p.get("look")
		if look is Dictionary:
			var j2 = look.get("job2", {})
			var j2a = look.get("job2_alt", {})
			if j2 is Dictionary:
				d["look_job2"] = j2.get("id", "")
				d["look_job2_name"] = j2.get("name", "")
			if j2a is Dictionary:
				d["look_job2_alt"] = j2a.get("id", "")
				d["look_job2_alt_name"] = j2a.get("name", "")
	if m != null:
		d["time"] = m.get("time")
		d["running"] = m.get("running")
		d["autopilot"] = m.get("autopilot")
		d["stage_id"] = m.get("stage_id")
		d["endless"] = m.get("endless")
		d["hel_tower"] = str(m.get("hel_tower"))
		d["tower"] = str(m.get("tower"))
		d["tower_run"] = str(m.get("tower_run"))
		d["tower_events"] = str(m.get("tower_events"))
		d["next_portal"] = str(_next_portal_target(m))
		var mvp = get_tree().root.get_node_or_null("Main/MvpRaid")
		if mvp != null:
			d["mvp_state"] = str(mvp.get("state"))
			d["mvp_id"] = str(mvp.get("mvp"))
			d["mvp_portal"] = str(mvp.get("portal_pos"))
			d["mvp_sealed"] = bool(mvp.get("portal_sealed"))
	var save = get_tree().root.get_node_or_null("Save")
	if save != null:
		for k in ["auto_job", "job_path", "class_level", "auto_skill", "random_pick", "auto_pick"]:
			d["save_" + k] = save.get(k)
	var gd = get_tree().root.get_node_or_null("GameData")
	if gd != null:
		for k in ["auto_job", "job_path", "class_level"]:
			d["gd_" + k] = gd.get(k)
	if OS.has_feature("web"):
		JavaScriptBridge.eval("window.__mcDiag = %s;" % JSON.stringify(d))

func status() -> Dictionary:
	var m := _main()
	var p := _player(m)
	if m == null or p == null:
		return {"in_run": false}
	var es = m.get("enemies")
	var ps = m.get("pickups")
	return {
		"in_run": true,
		"hp": p.get("hp"),
		"max_hp": p.get("max_hp"),
		"level": p.get("level"),
		"kills": m.get("kills"),
		"enemies": es.size() if es is Array else -1,
		"pickups": ps.size() if ps is Array else -1,
		"tampered": p.get("tampered"),
		"time": m.get("time"),
	}
