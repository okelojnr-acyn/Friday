package org

import (
	"bytes"
	"strings"
	"testing"
)

func TestCheckLogo(t *testing.T) {
	png := []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
	webp := []byte("RIFF\x00\x00\x00\x00WEBPVP8 ")
	if msg := checkLogo("image/png", png); msg != "" {
		t.Fatalf("png refused: %s", msg)
	}
	if msg := checkLogo("image/webp; charset=binary", webp); msg != "" {
		t.Fatalf("webp refused: %s", msg)
	}
	for name, c := range map[string]struct {
		ct   string
		data []byte
	}{
		"empty":       {"image/png", nil},
		"svg":         {"image/svg+xml", []byte("<svg xmlns='http://www.w3.org/2000/svg'/>")},
		"html as png": {"image/png", []byte("<html><script>alert(1)</script>")},
		"type lies":   {"image/jpeg", png},
		"too big":     {"image/png", append(png, bytes.Repeat([]byte{0}, maxLogoBytes)...)},
	} {
		if checkLogo(c.ct, c.data) == "" {
			t.Errorf("%s: accepted", name)
		}
	}
	if !strings.HasPrefix(LogoURL("https://k.example/", "o", "s"), "https://k.example/public/logos/o?v=s") {
		t.Errorf("url: %s", LogoURL("https://k.example/", "o", "s"))
	}
}
