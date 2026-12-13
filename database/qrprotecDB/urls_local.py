"""URLs de l'API locale : administration complete, sans cle, reservee au front local."""
from django.contrib import admin
from django.urls import include, path

from inventory.urls import desk_patterns, local_patterns, public_patterns, web_patterns

urlpatterns = [
    path('admin/', admin.site.urls),
    path('api/', include(desk_patterns + local_patterns + public_patterns)),
    path('', include(web_patterns)),
]
