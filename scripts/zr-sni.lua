-- zr-sni.lua: passive TLS SNI / HTTP Host recorder for Zapret-Reloaded Traffic view.
-- Writes deduplicated "<ipv4> <hostname>" lines to /tmp/zapret-reloaded-sni.map.
-- Returns nil so packet verdicts and downstream desync actions are untouched.

local SNI_FILE = "/tmp/zapret-reloaded-sni.map"
local SNI_MAX = 1500
local _zr_sni_map = {}
local _zr_sni_n = 0

function zr_sni_log(ctx, desync)
	if not desync or not desync.outgoing then return end
	local host = desync.track and desync.track.hostname
	if not host or #host == 0 or #host > 253 then return end
	local ip = desync.target and desync.target.ip and ntop(desync.target.ip)
	if not ip or #ip == 0 then return end
	if _zr_sni_map[ip] == host then return end

	if _zr_sni_n >= SNI_MAX then
		_zr_sni_map = {}
		_zr_sni_n = 0
		local f = io.open(SNI_FILE, "w")
		if f then
			f:write(ip, " ", host, "\n")
			f:close()
			_zr_sni_map[ip] = host
			_zr_sni_n = 1
		end
		return
	end

	local f = io.open(SNI_FILE, "a")
	if f then
		f:write(ip, " ", host, "\n")
		f:close()
		if _zr_sni_map[ip] == nil then
			_zr_sni_n = _zr_sni_n + 1
		end
		_zr_sni_map[ip] = host
	end
end
