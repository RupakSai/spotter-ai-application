from rest_framework.decorators import api_view
from rest_framework.request import Request
from rest_framework.response import Response


@api_view(["GET", "HEAD"])
def health(request: Request) -> Response:
    return Response({"status": "ok"}, headers={"Cache-Control": "no-store"})
